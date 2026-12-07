import { describe, expect, it } from 'vitest';
import { EVENT_PARTICIPATIONS, EVENT_STATUSES } from './domain';
import {
  EVENT_TRANSITIONS,
  canChangeEventStatus,
  createEventApiSchema,
  createEventSeriesSchema,
  eventStatusTarget,
  eventsQuerySchema,
  updateEventSchema,
  generateSeriesEvents,
  splitIntoPhaseSegments,
} from './schedule';

/** Цикл как в T&L (план 2.1): 90 мин день → 30 мин ночь. */
const CONFIG = {
  anchor: new Date('2026-01-01T00:00:00Z'),
  dayMinutes: 90,
  nightMinutes: 30,
};

function seriesInput(partial: Partial<Parameters<typeof generateSeriesEvents>[0]> = {}) {
  return createEventSeriesSchema.parse({
    name: 'Сбор гильдии',
    eventTypeId: 'et-1',
    mode: 'PVE',
    startsAt: '2026-03-03T17:00:00Z', // вторник
    endsAt: '2026-03-03T19:00:00Z',
    dkpReward: 10,
    raidLeadId: 'm-rl',
    weekdays: [2, 4], // вт, чт
    repeat: 'WEEKLY',
    until: '2026-03-30T23:59:59Z',
    ...partial,
  });
}

describe('generateSeriesEvents', () => {
  it('сохраняет фазу двухнедельного расписания при запросе далёкого окна', () => {
    const input = seriesInput({ interval: 2, until: null });
    const events = generateSeriesEvents(input, {
      from: new Date('2027-03-01T00:00:00Z'),
      to: new Date('2027-03-14T23:59:59Z'),
    });
    expect(events.map((event) => event.startsAt.toISOString())).toEqual([
      '2027-03-02T17:00:00.000Z',
      '2027-03-04T17:00:00.000Z',
    ]);
  });

  it('пропускает месяц без выбранного числа по местной дате', () => {
    const events = generateSeriesEvents(
      seriesInput({
        repeat: 'MONTHLY',
        offsetMinutes: 180,
        startsAt: new Date('2026-01-30T22:00:00Z'),
        endsAt: new Date('2026-01-30T23:00:00Z'),
        until: new Date('2026-03-31T20:59:59Z'),
      }),
    );
    expect(events.map((event) => event.startsAt.toISOString())).toEqual([
      '2026-01-30T22:00:00.000Z',
      '2026-03-30T22:00:00.000Z',
    ]);
  });

  it('повторяет последний четверг выбранного месяца каждый год', () => {
    const events = generateSeriesEvents(
      seriesInput({
        repeat: 'YEARLY',
        monthPattern: 'LAST',
        startsAt: new Date('2026-11-26T17:00:00Z'),
        endsAt: new Date('2026-11-26T18:00:00Z'),
        until: new Date('2027-11-25T17:00:00Z'),
      }),
    );
    expect(events.map((event) => event.startsAt.toISOString())).toEqual([
      '2026-11-26T17:00:00.000Z',
      '2027-11-25T17:00:00.000Z',
    ]);
  });

  it('у повторов по будням сохраняет первый ивент и пропускает выходные', () => {
    const events = generateSeriesEvents(
      seriesInput({
        repeat: 'WEEKDAYS',
        startsAt: new Date('2026-03-07T17:00:00Z'),
        endsAt: new Date('2026-03-07T18:00:00Z'),
        until: new Date('2026-03-10T17:00:00Z'),
      }),
    );
    expect(events.map((event) => event.startsAt.toISOString())).toEqual([
      '2026-03-07T17:00:00.000Z',
      '2026-03-09T17:00:00.000Z',
      '2026-03-10T17:00:00.000Z',
    ]);
  });
  it.each([
    { scope: 'GUILD', kpId: 'kp', packId: null },
    { scope: 'KP', kpId: null, packId: null },
    { scope: 'KP', kpId: 'kp', packId: 'pack' },
    { scope: 'PACK', kpId: 'kp', packId: null },
    { scope: 'PACK', kpId: null, packId: 'pack' },
  ])('отклоняет неполный или несовместимый состав %j', (scope) => {
    const input = { ...seriesInput(), ...scope };
    expect(createEventApiSchema.safeParse(input).success).toBe(false);
    expect(createEventSeriesSchema.safeParse(input).success).toBe(false);
  });
  it('«вт/чт 20:00 × 4 недели» — 8 ивентов, вт и чт каждой недели', () => {
    const events = generateSeriesEvents(seriesInput());

    expect(events).toHaveLength(8);
    const days = events.map((e) => e.startsAt.toISOString().slice(0, 10));
    expect(days).toEqual([
      '2026-03-03',
      '2026-03-05', // неделя 1: вт, чт
      '2026-03-10',
      '2026-03-12',
      '2026-03-17',
      '2026-03-19',
      '2026-03-24',
      '2026-03-26',
    ]);
    // Время суток и длительность — как у первого
    for (const event of events) {
      expect(event.startsAt.toISOString().slice(11, 19)).toBe('17:00:00');
      expect(event.endsAt.getTime() - event.startsAt.getTime()).toBe(2 * 60 * 60 * 1000);
    }
  });

  it('первый ивент входит всегда, даже если его день недели не в weekdays', () => {
    const events = generateSeriesEvents(seriesInput({ weekdays: [1] })); // только пн
    // Сам вт + пн каждой недели (первый пн — через 6 дней после вт)
    expect(events).toHaveLength(5);
    expect(events[0]!.startsAt.toISOString().slice(0, 10)).toBe('2026-03-03');
    expect(events[1]!.startsAt.toISOString().slice(0, 10)).toBe('2026-03-09');
    expect(events[1]!.startsAt.getUTCDay()).toBe(1);
  });

  it('дата окончания ограничивает первую неделю', () => {
    const events = generateSeriesEvents(seriesInput({ until: new Date('2026-03-09T23:59:59Z') }));
    expect(events).toHaveLength(2);
  });

  it('конец раньше начала — ошибка', () => {
    expect(() =>
      generateSeriesEvents(
        seriesInput({ startsAt: '2026-03-03T19:00:00Z', endsAt: '2026-03-03T17:00:00Z' }),
      ),
    ).toThrow('позже начала');
  });
});

describe('Ставка бонуса рейд-лидера', () => {
  it.each([-1, 0.5, 101])('отклоняет ставку %s', (raidLeadBonusPercent) => {
    const result = createEventApiSchema.safeParse({ ...seriesInput(), raidLeadBonusPercent });

    expect(result.error?.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: ['raidLeadBonusPercent'] })]),
    );
  });

  it('отклоняет даже нулевую ставку у добровольного ивента', () => {
    const result = createEventApiSchema.safeParse({
      ...seriesInput(),
      participation: 'VOLUNTARY',
      dkpReward: undefined,
      raidLeadBonusPercent: 0,
    });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ['raidLeadBonusPercent'] }),
    ]);
  });
});

describe('createEventApiSchema', () => {
  it('принимает валидный ивент, плата положительная', () => {
    const parsed = createEventApiSchema.parse({
      name: 'Сбор гильдии',
      eventTypeId: 'et-1',
      mode: 'PVP',
      startsAt: '2026-03-03T17:00:00Z',
      endsAt: '2026-03-03T19:00:00Z',
      dkpReward: 10,
      raidLeadId: 'm-rl',
    });
    expect(parsed.mode).toBe('PVP');
    expect(parsed.startsAt).toBeInstanceOf(Date);
  });

  it('нулевая/отрицательная плата отвергается (решение 1)', () => {
    expect(() =>
      createEventApiSchema.parse({
        name: 'Сбор гильдии',
        eventTypeId: 'et-1',
        mode: 'PVE',
        startsAt: '2026-03-03T17:00:00Z',
        endsAt: '2026-03-03T19:00:00Z',
        dkpReward: 0,
        raidLeadId: 'm-rl',
      }),
    ).toThrow();
  });
});

describe('режим участия (issue #351)', () => {
  const base = {
    name: 'Фарм подземелий',
    eventTypeId: 'et-1',
    mode: 'PVE' as const,
    startsAt: '2026-03-03T17:00:00Z',
    endsAt: '2026-03-03T19:00:00Z',
  };

  it('старый запрос без поля participation создаёт обязательный ивент', () => {
    const parsed = createEventApiSchema.parse({ ...base, dkpReward: 10, raidLeadId: 'm-rl' });
    expect(parsed.participation).toBe('MANDATORY');
  });

  it('обязательный ивент требует плату ДКП и РЛ', () => {
    expect(
      createEventApiSchema.safeParse({ ...base, participation: 'MANDATORY', raidLeadId: 'm-rl' })
        .success,
    ).toBe(false);
    expect(
      createEventApiSchema.safeParse({ ...base, participation: 'MANDATORY', dkpReward: 10 })
        .success,
    ).toBe(false);
  });

  it('добровольный ивент — без платы ДКП и РЛ, организатора подставит сервер', () => {
    const parsed = createEventApiSchema.parse({ ...base, participation: 'VOLUNTARY' });
    expect(parsed.scope).toBe('GUILD');
    expect(parsed.dkpReward).toBeUndefined();
    expect(parsed.raidLeadId).toBeUndefined();
  });

  it('добровольный ивент с платой ДКП отвергается', () => {
    expect(
      createEventApiSchema.safeParse({ ...base, participation: 'VOLUNTARY', dkpReward: 10 })
        .success,
    ).toBe(false);
  });

  it.each([
    { scope: 'KP' as const, kpId: 'kp-1', packId: null },
    { scope: 'PACK' as const, kpId: 'kp-1', packId: 'pack-1' },
  ])('добровольный ивент не сужается до КП/пака (%o)', (scope) => {
    expect(
      createEventApiSchema.safeParse({ ...base, participation: 'VOLUNTARY', ...scope }).success,
    ).toBe(false);
  });

  it('серия добровольных ивентов отвергается', () => {
    expect(
      createEventSeriesSchema.safeParse({
        ...base,
        participation: 'VOLUNTARY',
        repeat: 'WEEKLY',
        until: '2026-03-31T17:00:00Z',
      }).success,
    ).toBe(false);
  });
});

describe('лимит набора (issue #353)', () => {
  const base = {
    name: 'Фарм подземелий',
    eventTypeId: 'et-1',
    mode: 'PVE' as const,
    startsAt: '2026-03-03T17:00:00Z',
    endsAt: '2026-03-03T19:00:00Z',
  };

  it('добровольный ивент принимает положительный лимит мест', () => {
    const parsed = createEventApiSchema.parse({
      ...base,
      participation: 'VOLUNTARY',
      signupLimit: 20,
    });
    expect(parsed.signupLimit).toBe(20);
  });

  it('обязательный ивент с лимитом набора отвергается', () => {
    expect(
      createEventApiSchema.safeParse({
        ...base,
        participation: 'MANDATORY',
        dkpReward: 10,
        raidLeadId: 'm-rl',
        signupLimit: 20,
      }).success,
    ).toBe(false);
  });

  it('редактирование: null снимает лимит, ноль отвергается', () => {
    expect(updateEventSchema.parse({ signupLimit: null }).signupLimit).toBeNull();
    expect(updateEventSchema.parse({ signupLimit: 20 }).signupLimit).toBe(20);
    expect(updateEventSchema.safeParse({ signupLimit: 0 }).success).toBe(false);
  });

  it('открытость набора при создании (issue #354): только добровольному, без поля — открыт', () => {
    const voluntary = createEventApiSchema.parse({
      ...base,
      participation: 'VOLUNTARY',
      signupOpen: false,
    });
    expect(voluntary.signupOpen).toBe(false);
    expect(
      createEventApiSchema.parse({ ...base, participation: 'VOLUNTARY' }).signupOpen,
    ).toBeUndefined();
    expect(
      createEventApiSchema.safeParse({
        ...base,
        participation: 'MANDATORY',
        dkpReward: 10,
        raidLeadId: 'm-rl',
        signupOpen: false,
      }).success,
    ).toBe(false);
  });
});

describe('EVENT_TRANSITIONS', () => {
  it('обязательный ивент (план 2.1, решение 29): planned→running→подведение итогов; отменить можно из planned и running', () => {
    const mandatory = EVENT_TRANSITIONS.MANDATORY;
    expect(mandatory.PLANNED).toEqual(['RUNNING', 'CANCELLED']);
    expect(mandatory.RUNNING).toEqual(['FINALIZING', 'CANCELLED']);
    // «Завершён» даёт только «Подвести итоги»; отменить окончившийся рейд нельзя.
    expect(mandatory.FINALIZING).toEqual([]);
    expect(mandatory.FINISHED).toEqual([]);
    expect(mandatory.CANCELLED).toEqual([]);
  });

  it('добровольный ивент без кодов и итогов: running→finished сразу, без подведения итогов', () => {
    const voluntary = EVENT_TRANSITIONS.VOLUNTARY;
    expect(voluntary.PLANNED).toEqual(['RUNNING', 'CANCELLED']);
    expect(voluntary.RUNNING).toEqual(['FINISHED', 'CANCELLED']);
    expect(voluntary.FINALIZING).toEqual([]);
    expect(voluntary.FINISHED).toEqual([]);
    expect(voluntary.CANCELLED).toEqual([]);
  });

  it('все статусы описаны для обоих режимов участия', () => {
    for (const participation of EVENT_PARTICIPATIONS) {
      expect(Object.keys(EVENT_TRANSITIONS[participation]).sort()).toEqual(
        [...EVENT_STATUSES].sort(),
      );
    }
  });
});

describe('eventStatusTarget / canChangeEventStatus', () => {
  it('«Завершить ивент» обязательного ивента — FINALIZING, каким бы ни был запрос: FINALIZING или FINISHED', () => {
    expect(eventStatusTarget('FINALIZING', 'MANDATORY')).toBe('FINALIZING');
    // вкладка, открытая с версии до промежуточного статуса, шлёт FINISHED
    expect(eventStatusTarget('FINISHED', 'MANDATORY')).toBe('FINALIZING');
    expect(eventStatusTarget('RUNNING', 'MANDATORY')).toBe('RUNNING');
    expect(eventStatusTarget('CANCELLED', 'MANDATORY')).toBe('CANCELLED');
  });

  it('у добровольного ивента запрос не переиначивается', () => {
    expect(eventStatusTarget('FINISHED', 'VOLUNTARY')).toBe('FINISHED');
    expect(eventStatusTarget('FINALIZING', 'VOLUNTARY')).toBe('FINALIZING');
    expect(eventStatusTarget('RUNNING', 'VOLUNTARY')).toBe('RUNNING');
  });

  it('обязательный ивент нельзя завершить кнопкой: только подведение итогов, оттуда — ни отмена, ни возврат', () => {
    expect(canChangeEventStatus('RUNNING', 'FINALIZING', 'MANDATORY')).toBe(true);
    expect(canChangeEventStatus('RUNNING', 'FINISHED', 'MANDATORY')).toBe(true);
    expect(canChangeEventStatus('PLANNED', 'RUNNING', 'MANDATORY')).toBe(true);
    expect(canChangeEventStatus('RUNNING', 'CANCELLED', 'MANDATORY')).toBe(true);
    expect(canChangeEventStatus('FINALIZING', 'CANCELLED', 'MANDATORY')).toBe(false);
    expect(canChangeEventStatus('FINALIZING', 'FINISHED', 'MANDATORY')).toBe(false);
    expect(canChangeEventStatus('FINALIZING', 'RUNNING', 'MANDATORY')).toBe(false);
    expect(canChangeEventStatus('PLANNED', 'FINALIZING', 'MANDATORY')).toBe(false);
    expect(canChangeEventStatus('FINISHED', 'CANCELLED', 'MANDATORY')).toBe(false);
  });

  it('добровольный ивент: running→finished, а подведение итогов ему недоступно', () => {
    expect(canChangeEventStatus('RUNNING', 'FINISHED', 'VOLUNTARY')).toBe(true);
    expect(canChangeEventStatus('RUNNING', 'FINALIZING', 'VOLUNTARY')).toBe(false);
    expect(canChangeEventStatus('PLANNED', 'FINISHED', 'VOLUNTARY')).toBe(false);
    expect(canChangeEventStatus('PLANNED', 'CANCELLED', 'VOLUNTARY')).toBe(true);
  });

  it('неизвестный статус ивента не допускает переходов', () => {
    expect(canChangeEventStatus('WHATEVER', 'RUNNING', 'MANDATORY')).toBe(false);
  });
});

describe('eventsQuerySchema', () => {
  it('фильтры периода, типа и режима', () => {
    const parsed = eventsQuerySchema.parse({
      from: '2026-03-01',
      to: '2026-04-01',
      name: 'Сбор гильдии',
      eventTypeId: 'et-1',
      mode: 'PVE',
    });
    expect(parsed.from).toBeInstanceOf(Date);
    expect(parsed.mode).toBe('PVE');
  });
});

describe('splitIntoPhaseSegments', () => {
  it('ивент внутри одной фазы — один сегмент', () => {
    // 00:10–00:20 — ночь первого цикла (день 0:00–1:30, ночь 1:30–2:00)
    const segments = splitIntoPhaseSegments(
      new Date('2026-01-01T00:10:00Z'),
      new Date('2026-01-01T00:20:00Z'),
      CONFIG,
    );
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ phase: 'DAY' });
  });

  it('ивент, накрывающий смену фаз, — сегментирован', () => {
    // 1:20–1:50: день до 1:30, потом ночь до 2:00 → два сегмента
    const segments = splitIntoPhaseSegments(
      new Date('2026-01-01T01:20:00Z'),
      new Date('2026-01-01T01:50:00Z'),
      CONFIG,
    );
    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({
      phase: 'DAY',
      startsAt: new Date('2026-01-01T01:20:00Z'),
      endsAt: new Date('2026-01-01T01:30:00Z'),
    });
    expect(segments[1]).toMatchObject({
      phase: 'NIGHT',
      startsAt: new Date('2026-01-01T01:30:00Z'),
      endsAt: new Date('2026-01-01T01:50:00Z'),
    });
  });

  it('длинный ивент через несколько циклов — фазы чередуются', () => {
    // 5 часов = 2.5 цикла
    const segments = splitIntoPhaseSegments(
      new Date('2026-01-01T00:00:00Z'),
      new Date('2026-01-01T05:00:00Z'),
      CONFIG,
    );
    expect(segments.length).toBeGreaterThan(4);
    const phases = segments.map((s) => s.phase);
    expect(phases[0]).toBe('DAY');
    expect(phases).not.toEqual([phases[0]!]);
    // Сегменты плотно прилегают друг к другу
    for (let i = 1; i < segments.length; i++) {
      expect(segments[i]!.startsAt.getTime()).toBe(segments[i - 1]!.endsAt.getTime());
    }
    // Последний сегмент обрезан концом ивента
    expect(segments.at(-1)!.endsAt.getTime()).toBe(new Date('2026-01-01T05:00:00Z').getTime());
  });

  it('пустой/перевёрнутый интервал — без сегментов', () => {
    expect(
      splitIntoPhaseSegments(
        new Date('2026-01-01T01:00:00Z'),
        new Date('2026-01-01T01:00:00Z'),
        CONFIG,
      ),
    ).toEqual([]);
    expect(
      splitIntoPhaseSegments(
        new Date('2026-01-01T01:00:00Z'),
        new Date('2026-01-01T00:00:00Z'),
        CONFIG,
      ),
    ).toEqual([]);
  });

  it('интервал целиком до якоря — без сегментов, исключения нет (#133)', () => {
    // якорь 2026-01-01T00:00:00Z, ивент накануне — фазы не определены
    expect(
      splitIntoPhaseSegments(
        new Date('2025-12-31T20:00:00Z'),
        new Date('2025-12-31T22:00:00Z'),
        CONFIG,
      ),
    ).toEqual([]);
  });

  it('интервал, пересекающий якорь, — сегменты от якоря (#133)', () => {
    // 23:50 (до якоря) — 01:00: фазы считаются с якоря, первый сегмент — день
    const segments = splitIntoPhaseSegments(
      new Date('2025-12-31T23:50:00Z'),
      new Date('2026-01-01T01:00:00Z'),
      CONFIG,
    );
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      phase: 'DAY',
      startsAt: new Date('2026-01-01T00:00:00Z'), // якорь
      endsAt: new Date('2026-01-01T01:00:00Z'), // обрезан концом ивента
    });
  });
});

it('название обязательно, обрезается по краям и не может быть пустым', () => {
  const base = seriesInput();
  expect(createEventApiSchema.parse({ ...base, name: '  Сбор  ' }).name).toBe('Сбор');
  for (const name of ['', ' ', undefined, 'x'.repeat(121)])
    expect(createEventApiSchema.safeParse({ ...base, name }).success).toBe(false);
});

describe('Повторы до даты окончания', () => {
  it('ежедневно включает последний день и сохраняет время/длительность через смену года', () => {
    const events = generateSeriesEvents(
      seriesInput({
        repeat: 'DAILY',
        startsAt: new Date('2026-12-30T23:00:00Z'),
        endsAt: new Date('2026-12-31T01:00:00Z'),
        until: new Date('2027-01-02T23:00:00Z'),
      }),
    );
    expect(events.map((e) => e.startsAt.toISOString())).toEqual([
      '2026-12-30T23:00:00.000Z',
      '2026-12-31T23:00:00.000Z',
      '2027-01-01T23:00:00.000Z',
      '2027-01-02T23:00:00.000Z',
    ]);
    expect(events.every((e) => +e.endsAt - +e.startsAt === 7200000)).toBe(true);
  });
  it('високосный день сохраняется, первый ивент входит при совпадении границы', () => {
    const first = seriesInput({
      repeat: 'DAILY',
      startsAt: new Date('2024-02-28T17:00:00Z'),
      endsAt: new Date('2024-02-28T19:00:00Z'),
      until: new Date('2024-03-01T17:00:00Z'),
    });
    expect(generateSeriesEvents(first).map((e) => e.startsAt.getUTCDate())).toEqual([28, 29, 1]);
    expect(generateSeriesEvents({ ...first, until: first.startsAt })).toHaveLength(1);
  });
  it('еженедельно без дополнительных дней повторяет день старта', () => {
    const events = generateSeriesEvents(seriesInput({ weekdays: [] }));
    expect(events).toHaveLength(4);
    expect(events.every((e) => e.startsAt.getUTCDay() === 2)).toBe(true);
  });
  it('ранняя дата окончания и пропущенные параметры не принимаются', () => {
    const first = seriesInput();
    for (const body of [
      { ...first, until: '2026-03-02' },
      { ...first, until: undefined },
      { ...first, repeat: undefined },
    ])
      expect(createEventSeriesSchema.safeParse(body).success).toBe(false);
  });
  it('технический предел не обрезает серию молча и проверяется до большого цикла', () => {
    const first = seriesInput({ repeat: 'DAILY' });
    expect(
      generateSeriesEvents({ ...first, until: new Date(+first.startsAt + 999 * 86400000) }),
    ).toHaveLength(1000);
    expect(() =>
      generateSeriesEvents({ ...first, until: new Date(+first.startsAt + 1000 * 86400000) }),
    ).toThrow('Разбейте серию');
    expect(() => generateSeriesEvents({ ...first, until: new Date('9999-01-01') })).toThrow(
      'Разбейте серию',
    );
  });
});
