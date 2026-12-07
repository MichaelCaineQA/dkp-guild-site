import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { EventsDb, EventsActor } from './events.service';
import { EventsService } from './events.service';

interface EventRecord {
  scope: 'GUILD' | 'KP' | 'PACK';
  kpId: string | null;
  packId: string | null;
  id: string;
  name: string;
  eventTypeId: string;
  mode: string;
  participation: 'MANDATORY' | 'VOLUNTARY';
  status: string;
  startsAt: Date;
  endsAt: Date;
  dkpReward: number;
  raidLeadBonusPercent: number;
  /** Включается окончанием рейда обязательного ивента; до него строка не несёт поля. */
  raidLeadBonusEnabled?: boolean;
  raidLeadId: string;
  creatorId?: string | null;
  place: string | null;
  notes: string | null;
  seriesId: string | null;
  signupLimit: number | null;
  signupOpen: boolean;
}

/** Запись набора добровольного ивента (#353). */
interface SignupRecord {
  id: string;
  eventId: string;
  memberId: string;
  createdById: string | null;
  createdAt: Date;
}

interface DropRecord {
  id: string;
  eventId: string;
  auctionId: string | null;
}

/** Строка истории ивента (issue #302): код, отметка посещения или запись журнала. */
interface HistoryRow {
  id: string;
  eventId: string;
}

type EventOrSeriesWhere = { eventId?: string; event?: { seriesId: string } };

/** Отказ удаления — предметный 409 с заданным текстом, а не ошибка БД. */
async function refusal(work: Promise<unknown>): Promise<ConflictException> {
  const error: unknown = await work.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ConflictException);
  return error as ConflictException;
}

function makeDb(seed: Array<Partial<EventRecord> & { id: string }> = []) {
  const events: EventRecord[] = seed.map((e) => ({
    scope: 'GUILD',
    kpId: null,
    packId: null,
    name: 'Сбор гильдии',
    eventTypeId: 'et-1',
    mode: 'PVE',
    participation: 'MANDATORY',
    status: 'PLANNED',
    startsAt: new Date('2026-03-03T17:00:00Z'),
    endsAt: new Date('2026-03-03T19:00:00Z'),
    dkpReward: 10,
    raidLeadBonusPercent: 10,
    raidLeadId: 'm-rl',
    place: null,
    notes: null,
    seriesId: null,
    signupLimit: null,
    signupOpen: true,
    ...e,
  }));
  const signups: SignupRecord[] = [];
  const drops: DropRecord[] = [];
  const codes: HistoryRow[] = [];
  const marks: HistoryRow[] = [];
  const entries: HistoryRow[] = [];
  const audit: Array<Record<string, string | null>> = [];
  const inScope = (row: HistoryRow, where: EventOrSeriesWhere) =>
    (!where.eventId || row.eventId === where.eventId) &&
    (!where.event?.seriesId ||
      events.find((e) => e.id === row.eventId)?.seriesId === where.event.seriesId);
  const findHistory =
    (rows: HistoryRow[]) =>
    async ({ where }: { where: EventOrSeriesWhere }) =>
      rows.find((row) => inScope(row, where)) ?? null;
  const db: EventsDb = {
    kP: {
      findUnique: async ({ where }) =>
        ['kp-1', 'kp-2'].includes(where.id) ? { id: where.id, name: where.id } : null,
    },
    pack: {
      findUnique: async ({ where }) =>
        where.id === 'pack-1' ? { id: where.id, name: 'Первый пак', kpId: 'kp-1' } : null,
    },
    $transaction: async (work) => {
      const snapshot = structuredClone(events);
      const snapshotDrops = structuredClone(drops);
      const snapshotSignups = structuredClone(signups);
      const logs = [...audit];
      try {
        return await work(db);
      } catch (error) {
        events.splice(0, events.length, ...snapshot);
        drops.splice(0, drops.length, ...snapshotDrops);
        signups.splice(0, signups.length, ...snapshotSignups);
        audit.splice(0, audit.length, ...logs);
        throw error;
      }
    },
    eventType: {
      findUnique: async ({ where }) =>
        where.id === 'et-1' ? { id: 'et-1', name: 'Гильдбосс' } : null,
    },
    member: {
      findUnique: async ({ where }) => {
        if (['m-rl', 'm-leader', 'm-member', 'm-other'].includes(where.id))
          return { id: where.id, nickname: where.id };
        if (where.id === 'm-blocked')
          return { id: where.id, nickname: where.id, blockedAt: new Date('2026-01-01') };
        return null;
      },
    },
    event: {
      findMany: async ({ where, orderBy }) => {
        expect(orderBy).toEqual({ startsAt: 'asc' });
        return events
          .filter((e) => (where.startsAt?.gte ? e.startsAt >= where.startsAt.gte : true))
          .filter((e) => (where.startsAt?.lte ? e.startsAt <= where.startsAt.lte : true))
          .filter((e) => (where.eventTypeId ? e.eventTypeId === where.eventTypeId : true))
          .filter((e) => (where.mode ? e.mode === where.mode : true))
          .filter((e) => (where.seriesId ? e.seriesId === where.seriesId : true))
          .map((e) => ({ ...e, eventType: { name: 'Гильдбосс' }, raidLead: { nickname: 'РЛ' } }));
      },
      findUnique: async ({ where }) => {
        const found = events.find((e) => e.id === where.id);
        return found
          ? {
              ...found,
              eventTypeName: 'Гильдбосс',
              raidLeadName: 'РЛ',
              scopeName: 'Вся гильдия',
              eventType: { name: 'Гильдбосс' },
              raidLead: { nickname: 'РЛ' },
            }
          : null;
      },
      create: async ({ data }) => {
        const created: EventRecord = {
          scope: data.scope,
          kpId: data.kpId,
          packId: data.packId,
          id: data.id ?? `e-${events.length + 1}`,
          name: data.name,
          eventTypeId: data.eventTypeId,
          mode: data.mode,
          participation: data.participation,
          status: 'PLANNED',
          startsAt: data.startsAt,
          endsAt: data.endsAt,
          dkpReward: data.dkpReward,
          raidLeadBonusPercent: data.raidLeadBonusPercent,
          raidLeadId: data.raidLeadId,
          creatorId: data.creatorId,
          place: data.place ?? null,
          notes: data.notes ?? null,
          seriesId: data.seriesId ?? null,
          signupLimit: data.signupLimit ?? null,
          signupOpen: data.signupOpen ?? true,
        };
        events.push(created);
        return created;
      },
      createMany: async ({ data }) => {
        for (const input of data) await db.event.create({ data: input });
        return { count: data.length };
      },
      update: async ({ where, data }) => {
        const event = events.find((e) => e.id === where.id)!;
        Object.assign(event, data);
        return event;
      },
      updateMany: async ({ where, data }) => {
        const matching = events.filter((event) => where.id.in.includes(event.id));
        for (const event of matching) Object.assign(event, data);
        return { count: matching.length };
      },
      deleteMany: async ({ where }) => {
        const doomed = events.filter(
          (e) => e.seriesId === where.seriesId && e.status === where.status,
        );
        for (const d of doomed) {
          events.splice(events.indexOf(d), 1);
        }
        return { count: doomed.length };
      },
      delete: async ({ where }) => {
        const index = events.findIndex((e) => e.id === where.id);
        if (index >= 0) {
          events.splice(index, 1);
        }
        return {};
      },
      count: async ({ where }) =>
        events.filter((e) => e.seriesId === where.seriesId && e.status !== 'PLANNED').length,
    },
    lootDrop: {
      findFirst: async ({ where }) =>
        drops.find((d) => {
          if (where.eventId && d.eventId !== where.eventId) return false;
          if (where.event?.seriesId) {
            const host = events.find((e) => e.id === d.eventId);
            if (!host || host.seriesId !== where.event.seriesId) return false;
          }
          if (where.NOT && !d.auctionId) return false;
          return true;
        }) ?? null,
      deleteMany: async ({ where }) => {
        let count = 0;
        for (let i = drops.length - 1; i >= 0; i -= 1) {
          const drop = drops[i]!;
          const byEvent = where.eventId ? drop.eventId === where.eventId : true;
          const bySeries = where.event?.seriesId
            ? events.find((e) => e.id === drop.eventId)?.seriesId === where.event.seriesId
            : true;
          if (byEvent && bySeries) {
            drops.splice(i, 1);
            count += 1;
          }
        }
        return { count };
      },
    },
    checkInCode: { findFirst: findHistory(codes) },
    attendance: { findFirst: findHistory(marks) },
    dkpEntry: {
      findFirst: findHistory(entries),
      findMany: async () => [],
      create: async () => ({ id: 'd-1' }),
    },
    auditLog: {
      create: async ({ data }) => {
        audit.push({
          actorMemberId: data.actorMemberId,
          action: data.action,
          entityType: data.entityType,
          entityId: data.entityId,
          comment: data.comment ?? null,
        });
      },
    },
    eventSignup: {
      findMany: async ({ where, orderBy }) => {
        expect(orderBy).toEqual({ createdAt: 'asc' });
        return signups
          .filter((row) => row.eventId === where.eventId)
          .map((row) => ({ ...row, member: { nickname: row.memberId } }));
      },
      findFirst: async ({ where }) =>
        signups.find((row) => row.eventId === where.eventId && row.memberId === where.memberId) ??
        null,
      count: async ({ where }) => signups.filter((row) => row.eventId === where.eventId).length,
      create: async ({ data }) => {
        const row: SignupRecord = {
          id: `su-${signups.length + 1}`,
          eventId: data.eventId,
          memberId: data.memberId,
          createdById: data.createdById,
          createdAt: new Date('2026-03-01T00:00:00Z'),
        };
        signups.push(row);
        return row;
      },
      deleteMany: async ({ where }) => {
        let count = 0;
        for (let i = signups.length - 1; i >= 0; i -= 1) {
          const row = signups[i]!;
          if (row.eventId === where.eventId && row.memberId === where.memberId) {
            signups.splice(i, 1);
            count += 1;
          }
        }
        return { count };
      },
    },
  };
  return { db, events, drops, codes, marks, entries, audit, signups };
}

const ACTOR: EventsActor = { memberId: 'm-leader', isAdmin: false, rank: 'GUILD_LEADER' };

function createBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Сбор гильдии',
    eventTypeId: 'et-1',
    mode: 'PVE',
    startsAt: '2026-03-03T17:00:00Z',
    endsAt: '2026-03-03T19:00:00Z',
    dkpReward: 10,
    raidLeadId: 'm-rl',
    ...overrides,
  };
}

describe('EventsService.create', () => {
  it('сохраняет состав пака и возвращает его имя', async () => {
    const { db } = makeDb();
    const service = new EventsService(db);
    const { id } = await service.create(
      createBody({ scope: 'PACK', kpId: 'kp-1', packId: 'pack-1' }),
      ACTOR,
    );
    expect(await service.getOne(id)).toMatchObject({
      scope: 'PACK',
      kpId: 'kp-1',
      packId: 'pack-1',
      scopeName: 'Первый пак',
    });
  });

  it('отклоняет пак из другой КП без сохранения и аудита', async () => {
    const { db, events, audit } = makeDb();
    await expect(
      new EventsService(db).create(
        createBody({ scope: 'PACK', kpId: 'kp-2', packId: 'pack-1' }),
        ACTOR,
      ),
    ).rejects.toThrow('Пак не принадлежит');
    expect(events).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('редактирует состав запланированного ивента, сохраняя плату', async () => {
    const { db } = makeDb([{ id: 'e' }]);
    const service = new EventsService(db);
    await service.update('e', { scope: 'KP', kpId: 'kp-1', packId: null }, ACTOR, 'GUILD_LEADER');
    expect(await service.getOne('e')).toMatchObject({
      scope: 'KP',
      kpId: 'kp-1',
      packId: null,
      dkpReward: 10,
    });
    await service.update('e', { scope: 'GUILD', kpId: null, packId: null }, ACTOR, 'GUILD_LEADER');
    expect(await service.getOne('e')).toMatchObject({ scope: 'GUILD', kpId: null, packId: null });
  });

  it('запрещает изменение состава идущего ивента', async () => {
    const { db } = makeDb([{ id: 'e', status: 'RUNNING' }]);
    await expect(
      new EventsService(db).update('e', { scope: 'KP', kpId: 'kp-1' }, ACTOR, 'GUILD_LEADER'),
    ).rejects.toThrow('только до начала');
  });

  it('частичное изменение не допускает несовместимой пары КП/пак', async () => {
    const { db } = makeDb([{ id: 'e', scope: 'PACK', kpId: 'kp-1', packId: 'pack-1' }]);
    await expect(
      new EventsService(db).update('e', { kpId: 'kp-2' }, ACTOR, 'GUILD_LEADER'),
    ).rejects.toThrow('Пак не принадлежит');
  });
  it('создаёт ивент и пишет аудит с платой и режимом', async () => {
    const { db, events, audit } = makeDb();
    const service = new EventsService(db);

    const result = await service.create(createBody({ creatorId: 'forged' }), ACTOR);
    expect(result.id).toBeDefined();
    expect(events[0].creatorId).toBe(ACTOR.memberId);
    expect(audit[0]).toMatchObject({ action: 'EVENT_CREATE', entityType: 'Event' });
    expect(audit[0]!.comment).toContain('плата 10 ДКП');
  });

  it('название сохраняется независимо от типа и читается в списке/карточке', async () => {
    const { db, events } = makeDb();
    const service = new EventsService(db);
    const { id } = await service.create(createBody({ name: 'Вечерний поход' }), ACTOR);
    expect(events[0].name).toBe('Вечерний поход');
    expect((await service.getOne(id)).name).toBe('Вечерний поход');
    await service.update(id, { name: 'Новый поход' }, ACTOR, 'GUILD_LEADER');
    expect((await service.getOne(id)).name).toBe('Новый поход');
  });

  it.each([
    [undefined, 10],
    [0, 0],
    [20, 20],
  ])('при создании со ставкой %s сохраняет %i%% бонуса РЛ', async (input, stored) => {
    const { db, events } = makeDb();
    const service = new EventsService(db);

    await service.create(createBody({ raidLeadBonusPercent: input }), ACTOR);

    expect(events[0].raidLeadBonusPercent).toBe(stored);
  });

  it('неизвестный тип ивента — 404', async () => {
    const { db } = makeDb();
    const service = new EventsService(db);

    await expect(service.create(createBody({ eventTypeId: 'et-x' }), ACTOR)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('неизвестный РЛ — 404', async () => {
    const { db } = makeDb();
    const service = new EventsService(db);

    await expect(service.create(createBody({ raidLeadId: 'm-x' }), ACTOR)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('конец раньше начала — 409', async () => {
    const { db } = makeDb();
    const service = new EventsService(db);

    await expect(
      service.create(createBody({ endsAt: '2026-03-03T16:00:00Z' }), ACTOR),
    ).rejects.toThrow(ConflictException);
  });
});

describe('добровольные ивенты (#351)', () => {
  const MEMBER_ACTOR: EventsActor = { memberId: 'm-member', isAdmin: false, rank: 'MEMBER' };
  const voluntaryBody = (overrides: Record<string, unknown> = {}) => ({
    name: 'Фарм подземелий',
    eventTypeId: 'et-1',
    mode: 'PVE',
    participation: 'VOLUNTARY',
    startsAt: '2026-03-03T17:00:00Z',
    endsAt: '2026-03-03T19:00:00Z',
    ...overrides,
  });

  it('активный участник создаёт добровольный ивент и становится его организатором', async () => {
    const { db, events, audit } = makeDb();
    const service = new EventsService(db);

    const { id } = await service.create(voluntaryBody(), MEMBER_ACTOR);
    expect(events[0]).toMatchObject({
      participation: 'VOLUNTARY',
      scope: 'GUILD',
      kpId: null,
      packId: null,
      dkpReward: 0,
      raidLeadId: 'm-member',
      creatorId: 'm-member',
    });
    const row = await service.getOne(id);
    expect(row.participation).toBe('VOLUNTARY');
    expect(audit[0]).toMatchObject({ action: 'EVENT_CREATE', actorMemberId: 'm-member' });
    expect(audit[0]!.comment).toContain('добровольный');
  });

  it('рядовой не может создать обязательный ивент — 403, права прежние', async () => {
    const { db, events } = makeDb();
    await expect(new EventsService(db).create(createBody(), MEMBER_ACTOR)).rejects.toThrow(
      ForbiddenException,
    );
    expect(events).toEqual([]);
  });

  it('добровольный создаётся с закрытым набором по signupOpen: false, без поля — открыт (#354)', async () => {
    const { db, events } = makeDb();
    const service = new EventsService(db);
    await service.create(voluntaryBody({ signupOpen: false }), MEMBER_ACTOR);
    expect(events[0]!.signupOpen).toBe(false);
    await service.create(voluntaryBody({ signupLimit: 10 }), MEMBER_ACTOR);
    expect(events[1]!.signupOpen).toBe(true);
  });

  it('обязательный ивент с signupOpen — 400 прямым запросом (#354)', async () => {
    const { db, events } = makeDb();
    await expect(
      new EventsService(db).create(createBody({ signupOpen: false }), MEMBER_ACTOR),
    ).rejects.toThrow(BadRequestException);
    expect(events).toEqual([]);
  });

  const reserveAdmin: EventsActor = { memberId: null, isAdmin: true, rank: null };

  it('резервный админ создаёт добровольный ивент с назначенным РЛ', async () => {
    const { db, events } = makeDb();
    await new EventsService(db).create(voluntaryBody({ raidLeadId: 'm-rl' }), reserveAdmin);
    expect(events[0]).toMatchObject({
      participation: 'VOLUNTARY',
      creatorId: null,
      raidLeadId: 'm-rl',
      dkpReward: 0,
    });
  });

  it('резервному админу нужен РЛ для добровольного ивента', async () => {
    const { db, events } = makeDb();
    await expect(new EventsService(db).create(voluntaryBody(), reserveAdmin)).rejects.toThrow(
      BadRequestException,
    );
    expect(events).toEqual([]);
  });

  it('резервный админ не может назначить РЛ, который покинул гильдию', async () => {
    const { db, events } = makeDb();
    await expect(
      new EventsService(db).create(voluntaryBody({ raidLeadId: 'm-blocked' }), reserveAdmin),
    ).rejects.toThrow(ConflictException);
    expect(events).toEqual([]);
  });

  it('назначенный резервным админом РЛ управляет набором', async () => {
    const { db } = makeDb();
    const service = new EventsService(db);
    const { id } = await service.create(voluntaryBody({ raidLeadId: 'm-rl' }), reserveAdmin);

    await expect(
      service.setSignupOpen(id, { open: false }, { ...MEMBER_ACTOR, memberId: 'm-rl' }),
    ).resolves.toEqual({ ok: true });
  });

  it('добровольный с чужим РЛ — 400: организатор только создатель', async () => {
    const { db } = makeDb();
    await expect(
      new EventsService(db).create(voluntaryBody({ raidLeadId: 'm-rl' }), MEMBER_ACTOR),
    ).rejects.toThrow(BadRequestException);
  });

  it('добровольный с областью КП/пака или платой ДКП — 400 прямым запросом', async () => {
    const { db } = makeDb();
    const service = new EventsService(db);
    await expect(
      service.create(voluntaryBody({ scope: 'KP', kpId: 'kp-1' }), MEMBER_ACTOR),
    ).rejects.toThrow(BadRequestException);
    await expect(service.create(voluntaryBody({ dkpReward: 5 }), MEMBER_ACTOR)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('серия добровольных ивентов — 400 прямым запросом', async () => {
    const { db, events } = makeDb();
    await expect(
      new EventsService(db).createSeries(
        {
          ...voluntaryBody(),
          repeat: 'WEEKLY',
          until: '2026-03-30T23:59:59Z',
        },
        ACTOR,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(events).toEqual([]);
  });

  it('организатор управляет своим добровольным ивентом, чужой рядовой — 403', async () => {
    const { db } = makeDb([{ id: 'e-1', participation: 'VOLUNTARY', creatorId: 'm-member' }]);
    const service = new EventsService(db);

    await service.update('e-1', { place: 'Вход в подземелье' }, MEMBER_ACTOR, 'MEMBER');
    expect((await service.getOne('e-1')).place).toBe('Вход в подземелье');

    await expect(
      service.update(
        'e-1',
        { place: 'Чужое место' },
        { memberId: 'm-other', isAdmin: false },
        'MEMBER',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('Глава/Админ/Офицер управляют любым добровольным ивентом', async () => {
    const { db } = makeDb([{ id: 'e-1', participation: 'VOLUNTARY', creatorId: 'm-member' }]);
    const service = new EventsService(db);

    await service.update('e-1', { place: 'Площадь' }, ACTOR, 'OFFICER');
    expect((await service.getOne('e-1')).place).toBe('Площадь');
  });

  it('старт и завершение добровольного не создают чек-ин кодов и бонуса РЛ', async () => {
    const { db, events } = makeDb([
      { id: 'e-1', participation: 'VOLUNTARY', creatorId: 'm-member', raidLeadId: 'm-member' },
    ]);
    const service = new EventsService(db);
    const launch = jest.fn();
    service.onEventCodeLaunch = launch;
    const createEntry = jest.fn();
    db.dkpEntry.create = createEntry;

    await service.changeStatus('e-1', { status: 'RUNNING' }, MEMBER_ACTOR);
    await service.changeStatus('e-1', { status: 'FINISHED' }, MEMBER_ACTOR);

    expect(events[0]!.status).toBe('FINISHED');
    expect(launch).not.toHaveBeenCalled();
    expect(createEntry).not.toHaveBeenCalled();
  });

  it('старт чужого добровольного ивента рядовым — 403', async () => {
    const { db } = makeDb([
      { id: 'e-1', participation: 'VOLUNTARY', creatorId: 'm-member', raidLeadId: 'm-member' },
    ]);
    await expect(
      new EventsService(db).changeStatus(
        'e-1',
        { status: 'RUNNING' },
        { memberId: 'm-other', isAdmin: false, rank: 'MEMBER' },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('добровольному нельзя сменить область или плату через PATCH', async () => {
    const { db, events } = makeDb([
      { id: 'e-1', participation: 'VOLUNTARY', creatorId: 'm-member', dkpReward: 0 },
    ]);
    const service = new EventsService(db);

    await expect(service.update('e-1', { dkpReward: 10 }, ACTOR, 'OFFICER')).rejects.toThrow(
      'нет платы ДКП',
    );
    await expect(
      service.update('e-1', { scope: 'KP', kpId: 'kp-1' }, ACTOR, 'OFFICER'),
    ).rejects.toThrow('только для всей гильдии');
    expect(events[0]).toMatchObject({ dkpReward: 0, scope: 'GUILD' });
  });
});

describe('EventsService.createSeries / deleteSeries', () => {
  it('«вт/чт × 4 недели» — 8 ивентов с общим seriesId, аудит серии', async () => {
    const { db, events, audit } = makeDb();
    const service = new EventsService(db);

    const result = await service.createSeries(
      { ...createBody(), weekdays: [2, 4], repeat: 'WEEKLY', until: '2026-03-30T23:59:59Z' },
      ACTOR,
    );
    expect(result.created).toBe(8);
    const series = events.filter((e) => e.seriesId === result.seriesId);
    expect(series).toHaveLength(8);
    expect(series.every((event) => event.creatorId === ACTOR.memberId)).toBe(true);
    expect(audit[0]).toMatchObject({ action: 'EVENT_SERIES_CREATE', entityId: result.seriesId });
  });

  it('сохраняет ставку бонуса РЛ во всех ивентах серии', async () => {
    const { db, events } = makeDb();
    const service = new EventsService(db);

    await service.createSeries(
      {
        ...createBody({ raidLeadBonusPercent: 0 }),
        repeat: 'DAILY',
        until: '2026-03-04T23:59:59Z',
      },
      ACTOR,
    );

    expect(events.map((event) => event.raidLeadBonusPercent)).toEqual([0, 0]);
  });

  it('серия удаляется целиком, пока все PLANNED', async () => {
    const { db, events } = makeDb();
    const service = new EventsService(db);

    const { seriesId } = await service.createSeries(
      { ...createBody(), weekdays: [2], repeat: 'WEEKLY', until: '2026-03-16T23:59:59Z' },
      ACTOR,
    );
    const result = await service.deleteSeries(seriesId, ACTOR);
    expect(result.deleted).toBe(2);
    expect(events.filter((e) => e.seriesId === seriesId)).toHaveLength(0);
  });

  it('если хоть один ивент серии не PLANNED — удаление запрещено (409)', async () => {
    const { db, events } = makeDb();
    const service = new EventsService(db);

    const { seriesId } = await service.createSeries(
      { ...createBody(), weekdays: [2], repeat: 'WEEKLY', until: '2026-03-16T23:59:59Z' },
      ACTOR,
    );
    events.find((e) => e.seriesId === seriesId)!.status = 'RUNNING';

    await expect(service.deleteSeries(seriesId, ACTOR)).rejects.toThrow(ConflictException);
  });
});

describe('EventsService.update', () => {
  it('офицер меняет время без передачи платы ДКП', async () => {
    const { db } = makeDb([{ id: 'e-1' }]);
    const service = new EventsService(db);

    await service.update('e-1', { startsAt: '2026-03-03T18:00:00Z' }, ACTOR, 'OFFICER');
    const after = await service.getOne('e-1');
    expect(after).toMatchObject({ startsAt: new Date('2026-03-03T18:00:00Z'), dkpReward: 10 });
  });

  it.each([0, -1, 2.5, 2_147_483_648, '2', null])(
    'отклоняет недопустимую плату %p',
    async (dkpReward) => {
      const { db, events, audit } = makeDb([{ id: 'e-1' }]);

      await expect(
        new EventsService(db).update('e-1', { dkpReward }, ACTOR, 'OFFICER'),
      ).rejects.toThrow(BadRequestException);
      expect(events[0]?.dkpReward).toBe(10);
      expect(audit).toHaveLength(0);
    },
  );

  it('идущий ивент отклоняет PATCH с платой и остальными изменениями целиком', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1', status: 'RUNNING' }]);

    await expect(
      new EventsService(db).update('e-1', { dkpReward: 4, place: 'Новое место' }, ACTOR, 'OFFICER'),
    ).rejects.toThrow('Плату ДКП можно менять только до начала ивента');
    expect(events[0]).toMatchObject({ dkpReward: 10, place: null });
    expect(audit).toHaveLength(0);
  });

  it('РЛ ивента (рядовой) может редактировать своё, чужой рядовой — 403', async () => {
    const { db } = makeDb([{ id: 'e-1', raidLeadId: 'm-rl' }]);
    const service = new EventsService(db);

    await expect(
      service.update(
        'e-1',
        { place: 'Место сбора' },
        { memberId: 'm-rl', isAdmin: false },
        'MEMBER',
      ),
    ).resolves.toEqual({ id: 'e-1' });

    await expect(
      service.update('e-1', { dkpReward: 4 }, { memberId: 'm-other', isAdmin: false }, 'MEMBER'),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('EventsService.changeStatus', () => {
  it('planned → running → «подведение итогов» по кнопкам, с аудитом (решение 29)', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1' }]);
    const service = new EventsService(db);

    await service.changeStatus('e-1', { status: 'RUNNING' }, ACTOR);
    await expect(service.changeStatus('e-1', { status: 'FINALIZING' }, ACTOR)).resolves.toEqual({
      id: 'e-1',
      status: 'FINALIZING',
    });

    expect(events[0]!.status).toBe('FINALIZING');
    expect(audit).toHaveLength(2);
    expect(audit[1]!.comment).toContain('RUNNING → FINALIZING');
  });

  it('«Завершён» даёт только «Подвести итоги»: из «подведения итогов» кнопкой — ни завершить, ни отменить, ни вернуть', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1', status: 'FINALIZING' }]);
    const service = new EventsService(db);

    for (const status of ['FINISHED', 'CANCELLED', 'RUNNING'] as const) {
      await expect(service.changeStatus('e-1', { status }, ACTOR)).rejects.toThrow(
        ConflictException,
      );
    }
    expect(events[0]!.status).toBe('FINALIZING');
    expect(audit).toHaveLength(0);
  });

  it('запрос FINISHED от вкладки прежней версии переводит обязательный ивент в «подведение итогов»', async () => {
    const { db, events } = makeDb([{ id: 'e-1', status: 'RUNNING' }]);
    const service = new EventsService(db);

    await expect(service.changeStatus('e-1', { status: 'FINISHED' }, ACTOR)).resolves.toEqual({
      id: 'e-1',
      status: 'FINALIZING',
    });
    expect(events[0]!.status).toBe('FINALIZING');
  });

  it('добровольный ивент без кодов завершается сразу, без «подведения итогов»', async () => {
    const voluntary = { id: 'e-1', participation: 'VOLUNTARY' as const, status: 'RUNNING' };
    const organizer: EventsActor = { memberId: 'm-rl', isAdmin: false, rank: 'MEMBER' };

    const direct = makeDb([voluntary]);
    await expect(
      new EventsService(direct.db).changeStatus('e-1', { status: 'FINISHED' }, organizer),
    ).resolves.toMatchObject({ status: 'FINISHED' });
    expect(direct.events[0]!.status).toBe('FINISHED');

    const refused = makeDb([voluntary]);
    await expect(
      new EventsService(refused.db).changeStatus('e-1', { status: 'FINALIZING' }, organizer),
    ).rejects.toThrow(ConflictException);
    expect(refused.events[0]!.status).toBe('RUNNING');
  });

  it('недопустимый переход — 409', async () => {
    const { db } = makeDb([{ id: 'e-1', status: 'FINISHED' }]);
    const service = new EventsService(db);

    await expect(service.changeStatus('e-1', { status: 'RUNNING' }, ACTOR)).rejects.toThrow(
      ConflictException,
    );
  });

  it('planned → cancelled можно, cancelled → planned нельзя', async () => {
    const { db } = makeDb([{ id: 'e-1' }]);
    const service = new EventsService(db);

    await service.changeStatus('e-1', { status: 'CANCELLED' }, ACTOR);
    await expect(service.changeStatus('e-1', { status: 'PLANNED' }, ACTOR)).rejects.toThrow(
      ConflictException,
    );
  });

  it('«Начать ивент» и «Завершить ивент» открывают окно кода своей фазы той же транзакцией (решение 23)', async () => {
    const { db, events } = makeDb([{ id: 'e-1' }]);
    const pressedAt = new Date('2026-03-03T16:45:00Z');
    const service = new EventsService(db, () => pressedAt);
    const launches: Array<[string, 'START' | 'END', Date]> = [];
    service.onEventCodeLaunch = async (tx, eventId, phase, actor, now) => {
      expect(tx).toBe(db); // транзакция та же, что меняет статус
      expect(actor).toBe(ACTOR);
      launches.push([eventId, phase, now]);
    };

    await service.changeStatus('e-1', { status: 'RUNNING' }, ACTOR);
    await service.changeStatus('e-1', { status: 'FINISHED' }, ACTOR);

    expect(launches).toEqual([
      ['e-1', 'START', pressedAt],
      ['e-1', 'END', pressedAt],
    ]);
    // Финальный код открыт, рейд окончен — итоги ждут управляющего.
    expect(events[0]!.status).toBe('FINALIZING');
  });

  it('окончание рейда: бонус РЛ включается и начисляется, отсутствующим — авто-отметка после коммита', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1', status: 'RUNNING' }]);
    const service = new EventsService(db);
    // РЛ отметился стартовым кодом на 5 ДКП — бонус 10% с округлением вверх.
    db.dkpEntry.findMany = async () => [{ amount: 5, type: 'CHECKIN_EARN' }];
    const createEntry = jest.spyOn(db.dkpEntry, 'create');
    const ended: Array<[string, Date, Date]> = [];
    service.onRaidEnded = async (eventId, startsAt, endsAt) => {
      ended.push([eventId, startsAt, endsAt]);
      return 2;
    };

    await service.changeStatus('e-1', { status: 'FINALIZING' }, ACTOR);

    expect(events[0]).toMatchObject({ status: 'FINALIZING', raidLeadBonusEnabled: true });
    expect(createEntry).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'RAID_LEAD_BONUS', amount: 1, memberId: 'm-rl' }),
    });
    expect(ended).toEqual([
      ['e-1', new Date('2026-03-03T17:00:00Z'), new Date('2026-03-03T19:00:00Z')],
    ]);
    expect(audit.map((row) => row.action)).toEqual(['EVENT_STATUS_CHANGE', 'ABSENCE_AUTO_MARK']);
  });

  it('старт не трогает бонус РЛ и авто-отметки', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1' }]);
    const service = new EventsService(db);
    const createEntry = jest.spyOn(db.dkpEntry, 'create');
    service.onRaidEnded = async () => 2;

    await service.changeStatus('e-1', { status: 'RUNNING' }, ACTOR);

    expect(events[0]!.raidLeadBonusEnabled).toBeUndefined();
    expect(createEntry).not.toHaveBeenCalled();
    expect(audit.map((row) => row.action)).toEqual(['EVENT_STATUS_CHANGE']);
  });

  it('отмена ивента окно кода не открывает', async () => {
    const { db } = makeDb([{ id: 'e-1' }]);
    const service = new EventsService(db);
    const launch = jest.fn();
    service.onEventCodeLaunch = launch;

    await service.changeStatus('e-1', { status: 'CANCELLED' }, ACTOR);

    expect(launch).not.toHaveBeenCalled();
  });

  it('сбой запуска кода откатывает и статус, и запись аудита', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1' }]);
    const service = new EventsService(db);
    service.onEventCodeLaunch = async () => {
      throw new Error('launch failure');
    };

    await expect(service.changeStatus('e-1', { status: 'RUNNING' }, ACTOR)).rejects.toThrow(
      'launch failure',
    );
    expect(events[0]!.status).toBe('PLANNED');
    expect(audit).toHaveLength(0);
  });

  it('статус перечитывается в транзакции: ивент уже начали другим нажатием — 409 без кода', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1' }]);
    const service = new EventsService(db);
    const launch = jest.fn();
    service.onEventCodeLaunch = launch;
    // Конкурент начал ивент после первой проверки (404) и до перечитывания.
    const findUnique = db.event.findUnique;
    let reads = 0;
    db.event.findUnique = async (args) => {
      reads += 1;
      if (reads === 2) events[0]!.status = 'RUNNING';
      return findUnique(args);
    };

    await expect(service.changeStatus('e-1', { status: 'RUNNING' }, ACTOR)).rejects.toThrow(
      ConflictException,
    );
    expect(launch).not.toHaveBeenCalled();
    expect(audit).toHaveLength(0);
  });

  it('Офицер и назначенный РЛ начинают и завершают ивент, рядовой без назначения получает 403', async () => {
    const member = { memberId: 'm-other', isAdmin: false, rank: 'MEMBER' as const };
    const raidLead = { memberId: 'm-rl', isAdmin: false, rank: 'MEMBER' as const };
    const officer = { memberId: 'm-officer', isAdmin: false, rank: 'OFFICER' as const };

    const stranger = makeDb([{ id: 'e-1' }]);
    const strangerService = new EventsService(stranger.db);
    await expect(
      strangerService.changeStatus('e-1', { status: 'RUNNING' }, member),
    ).rejects.toThrow(ForbiddenException);
    expect(stranger.events[0]!.status).toBe('PLANNED');

    const own = makeDb([{ id: 'e-1' }]);
    const ownService = new EventsService(own.db);
    await ownService.changeStatus('e-1', { status: 'RUNNING' }, raidLead);
    await ownService.changeStatus('e-1', { status: 'FINALIZING' }, raidLead);
    expect(own.events[0]!.status).toBe('FINALIZING');

    const unassigned = makeDb([{ id: 'e-1', creatorId: 'm-author' }]);
    const unassignedService = new EventsService(unassigned.db);
    await unassignedService.changeStatus('e-1', { status: 'RUNNING' }, officer);
    await unassignedService.changeStatus('e-1', { status: 'FINALIZING' }, officer);
    expect(unassigned.events[0]!.status).toBe('FINALIZING');
  });
});

describe('EventsService.list', () => {
  it('фильтрует по периоду, типу и режиму; сортировка по началу', async () => {
    const { db } = makeDb([
      { id: 'e-1', startsAt: new Date('2026-03-05T17:00:00Z'), mode: 'PVP' },
      { id: 'e-2', startsAt: new Date('2026-03-10T17:00:00Z') },
      { id: 'e-3', startsAt: new Date('2026-04-01T17:00:00Z') },
    ]);
    const service = new EventsService(db);

    const march = await service.list({ from: '2026-03-01', to: '2026-03-31' });
    expect(march.map((e) => e.id)).toEqual(['e-1', 'e-2']);

    const pvp = await service.list({ mode: 'PVP' });
    expect(pvp.map((e) => e.id)).toEqual(['e-1']);
  });
});

describe('EventsService.deleteOne', () => {
  it('удаляет PLANNED-ивент с аудитом', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1' }]);
    const service = new EventsService(db);

    await service.deleteOne('e-1', ACTOR);
    expect(events).toHaveLength(0);
    expect(audit[0]).toMatchObject({ action: 'EVENT_DELETE', entityId: 'e-1' });
  });

  it('не-PLANNED удалить нельзя — 409', async () => {
    const { db } = makeDb([{ id: 'e-1', status: 'RUNNING' }]);
    const service = new EventsService(db);

    await expect(service.deleteOne('e-1', ACTOR)).rejects.toThrow(ConflictException);
  });

  it('ивент с лотом аукциона не удаляется — 409, дроп остаётся (#109)', async () => {
    const { db, events, drops, audit } = makeDb([{ id: 'e-1' }]);
    drops.push({ id: 'd-1', eventId: 'e-1', auctionId: 'a-1' });
    const service = new EventsService(db);

    await expect(service.deleteOne('e-1', ACTOR)).rejects.toThrow(ConflictException);
    expect(events).toHaveLength(1);
    expect(drops).toHaveLength(1);
    expect(audit).toHaveLength(0);
  });

  it('дропы без лотов удаляются каскадом вместе с ивентом (#109)', async () => {
    const { db, events, drops, audit } = makeDb([{ id: 'e-1' }]);
    drops.push({ id: 'd-1', eventId: 'e-1', auctionId: null });
    drops.push({ id: 'd-2', eventId: 'e-1', auctionId: null });
    const service = new EventsService(db);

    await service.deleteOne('e-1', ACTOR);
    expect(events).toHaveLength(0);
    expect(drops).toHaveLength(0);
    expect(audit[0]).toMatchObject({ action: 'EVENT_DELETE', entityId: 'e-1' });
    expect(audit[0]!.comment).toContain('дропов: 2');
  });

  it.each([
    ['код чек-ина', 'codes', 'Чек-ин уже начался — отмените ивент вместо удаления'],
    ['отметка посещения', 'marks', 'Есть отметки посещения — отмените ивент вместо удаления'],
    ['запись журнала ДКП', 'entries', 'Есть записи журнала ДКП — отмените ивент вместо удаления'],
  ] as const)('%s не даёт удалить ивент — 409, без аудита (#302)', async (_, table, message) => {
    const { db, events, audit, ...history } = makeDb([{ id: 'e-1' }]);
    history[table].push({ id: 'row-1', eventId: 'e-1' });

    expect((await refusal(new EventsService(db).deleteOne('e-1', ACTOR))).message).toBe(message);
    expect(events).toHaveLength(1);
    expect(audit).toHaveLength(0);
  });

  it('код соседнего ивента не мешает удалить свой (#302)', async () => {
    const { db, events, codes } = makeDb([{ id: 'e-1' }, { id: 'e-2' }]);
    codes.push({ id: 'c-2', eventId: 'e-2' });

    await expect(new EventsService(db).deleteOne('e-1', ACTOR)).resolves.toEqual({ ok: true });
    expect(events.map((e) => e.id)).toEqual(['e-2']);
  });

  it('код, записанный после проверки первой попытки, после повтора даёт 409, а не ошибку БД (#302)', async () => {
    const { db, events, audit, codes } = makeDb([{ id: 'e-1' }]);
    const findCode = db.checkInCode.findFirst;
    let attempt = 0;
    db.checkInCode.findFirst = async (args) => {
      attempt += 1;
      if (attempt === 1) return null; // снимок первой попытки старше кода конкурента
      codes.push({ id: 'c-1', eventId: 'e-1' }); // повтор видит зафиксированный код
      return findCode(args);
    };
    // как PostgreSQL: DELETE при строке, записанной после снимка, — сбой сериализации
    db.event.delete = async () => {
      throw new Prisma.PrismaClientKnownRequestError('serialization failure', {
        code: 'P2034',
        clientVersion: 'test',
      });
    };

    const error = await refusal(new EventsService(db).deleteOne('e-1', ACTOR));
    expect(error.message).toBe('Чек-ин уже начался — отмените ивент вместо удаления');
    expect(attempt).toBe(2);
    expect(events).toHaveLength(1);
    expect(audit).toHaveLength(0);
  });

  it('ивент начали после проверки до транзакции — 409, ивент остаётся без аудита (#312)', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1' }]);
    const findUnique = db.event.findUnique;
    let reads = 0;
    db.event.findUnique = async (args) => {
      const row = await findUnique(args);
      reads += 1;
      // параллельный запрос нажал «Начать ивент» сразу после предварительной проверки
      if (reads === 1) events[0]!.status = 'RUNNING';
      return row;
    };

    const error = await refusal(new EventsService(db).deleteOne('e-1', ACTOR));
    expect(error.message).toBe('Удалить можно только запланированный ивент');
    expect(events).toHaveLength(1);
    expect(audit).toHaveLength(0);
  });

  it('после сбоя сериализации повтор перечитывает статус и отвечает 409, а не удаляет (#312)', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1' }]);
    const findUnique = db.event.findUnique;
    const remove = db.event.delete;
    let deletes = 0;
    db.event.findUnique = async (args) => {
      // конкурент начал ивент после снимка первой попытки — повтор видит новый статус
      if (deletes > 0) events[0]!.status = 'RUNNING';
      return findUnique(args);
    };
    db.event.delete = async (args) => {
      deletes += 1;
      if (deletes === 1)
        throw new Prisma.PrismaClientKnownRequestError('serialization failure', {
          code: 'P2034',
          clientVersion: 'test',
        });
      return remove(args);
    };

    const error = await refusal(new EventsService(db).deleteOne('e-1', ACTOR));
    expect(error.message).toBe('Удалить можно только запланированный ивент');
    expect(deletes).toBe(1);
    expect(events).toHaveLength(1);
    expect(audit).toHaveLength(0);
  });

  it('ивент передали другому РЛ после проверки до транзакции — 403, ивент остаётся (#312)', async () => {
    const { db, events, audit } = makeDb([{ id: 'e-1', raidLeadId: 'm-rl' }]);
    const findUnique = db.event.findUnique;
    let reads = 0;
    db.event.findUnique = async (args) => {
      const row = await findUnique(args);
      reads += 1;
      if (reads === 1) events[0]!.raidLeadId = 'other';
      return row;
    };

    const error: unknown = await new EventsService(db)
      .deleteOne('e-1', { memberId: 'm-rl', isAdmin: false, rank: 'MEMBER' })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(events).toHaveLength(1);
    expect(audit).toHaveLength(0);
  });
});

describe('EventsService.delete с дропами серии (#109)', () => {
  it('серия с лотом не удаляется — 409, дроп и ивенты остаются', async () => {
    const { db, events, drops, audit } = makeDb([
      { id: 'e-1', seriesId: 's' },
      { id: 'e-2', seriesId: 's' },
    ]);
    drops.push({ id: 'd-1', eventId: 'e-2', auctionId: 'a-1' });
    const service = new EventsService(db);

    await expect(service.deleteSeries('s', ACTOR)).rejects.toThrow(ConflictException);
    expect(events).toHaveLength(2);
    expect(drops).toHaveLength(1);
    expect(audit).toHaveLength(0);
  });

  it('дропы без лотов уходят вместе с серией, аудит считает дропы', async () => {
    const { db, events, drops, audit } = makeDb([
      { id: 'e-1', seriesId: 's' },
      { id: 'e-2', seriesId: 's' },
    ]);
    drops.push({ id: 'd-1', eventId: 'e-1', auctionId: null });
    const service = new EventsService(db);

    await expect(service.deleteSeries('s', ACTOR)).resolves.toEqual({ deleted: 2 });
    expect(events).toHaveLength(0);
    expect(drops).toHaveLength(0);
    expect(audit[0]).toMatchObject({ action: 'EVENT_SERIES_DELETE', entityId: 's' });
    expect(audit[0]!.comment).toContain('дропов: 1');
  });
});

describe('EventsService.deleteSeries: история чек-ина серии (#302)', () => {
  it.each([
    ['код чек-ина', 'codes', 'Чек-ин уже начался — отмените ивенты серии вместо удаления'],
    [
      'отметка посещения',
      'marks',
      'Есть отметки посещения — отмените ивенты серии вместо удаления',
    ],
    [
      'запись журнала ДКП',
      'entries',
      'Есть записи журнала ДКП — отмените ивенты серии вместо удаления',
    ],
  ] as const)(
    '%s у одного из ивентов — 409, серия, дропы и аудит без изменений',
    async (_, table, message) => {
      const { db, events, drops, audit, ...history } = makeDb([
        { id: 'e-1', seriesId: 's' },
        { id: 'e-2', seriesId: 's' },
      ]);
      history[table].push({ id: 'row-1', eventId: 'e-2' });
      drops.push({ id: 'd-1', eventId: 'e-1', auctionId: null });

      expect((await refusal(new EventsService(db).deleteSeries('s', ACTOR))).message).toBe(message);
      expect(events).toHaveLength(2);
      expect(drops).toHaveLength(1);
      expect(audit).toHaveLength(0);
    },
  );

  it('история ивента другой серии не мешает удалить свою', async () => {
    const { db, events, marks } = makeDb([
      { id: 'e-1', seriesId: 's' },
      { id: 'e-9', seriesId: 'other' },
    ]);
    marks.push({ id: 'a-9', eventId: 'e-9' });

    await expect(new EventsService(db).deleteSeries('s', ACTOR)).resolves.toEqual({ deleted: 1 });
    expect(events.map((e) => e.id)).toEqual(['e-9']);
  });
});

describe('EventsService.deleteSeries: статус в момент удаления (#312)', () => {
  const seed = [1, 2, 3, 4].map((n) => ({ id: `e-${n}`, seriesId: 's' }));
  const message = 'В серии есть незапланированные ивенты — удалить нельзя';

  it('один ивент серии начали после проверки до транзакции — 409, серия и дропы остаются, аудита нет', async () => {
    const { db, events, drops, audit } = makeDb(seed);
    drops.push({ id: 'd-1', eventId: 'e-1', auctionId: null });
    const count = db.event.count;
    let counted = false;
    db.event.count = async (args) => {
      const result = await count(args);
      if (!counted) {
        counted = true;
        events[1]!.status = 'RUNNING'; // параллельный запрос начал ивент после проверки
      }
      return result;
    };

    const error = await refusal(new EventsService(db).deleteSeries('s', ACTOR));
    expect(error.message).toBe(message);
    expect(events).toHaveLength(4);
    expect(drops).toHaveLength(1);
    expect(audit).toHaveLength(0);
  });

  it('после сбоя сериализации повтор видит начатый ивент — 409, а не частичное удаление (#312)', async () => {
    const { db, events, audit } = makeDb(seed);
    const findMany = db.event.findMany;
    const remove = db.event.deleteMany;
    let deletes = 0;
    db.event.findMany = async (args) => {
      // конкурент начал ивент после снимка первой попытки — повтор видит новый статус
      if (deletes > 0) events[1]!.status = 'RUNNING';
      return findMany(args);
    };
    db.event.deleteMany = async (args) => {
      deletes += 1;
      if (deletes === 1)
        throw new Prisma.PrismaClientKnownRequestError('serialization failure', {
          code: 'P2034',
          clientVersion: 'test',
        });
      return remove(args);
    };

    const error = await refusal(new EventsService(db).deleteSeries('s', ACTOR));
    expect(error.message).toBe(message);
    expect(deletes).toBe(1);
    expect(events).toHaveLength(4);
    expect(audit).toHaveLength(0);
  });

  it('РЛ: ивент серии передали другому после проверки до транзакции — 403, серия остаётся', async () => {
    const { db, events, audit } = makeDb(seed.map((e) => ({ ...e, raidLeadId: 'm-rl' })));
    const findMany = db.event.findMany;
    let reads = 0;
    db.event.findMany = async (args) => {
      const rows = await findMany(args);
      reads += 1;
      if (reads === 1) events[1]!.raidLeadId = 'other';
      return rows;
    };

    const error: unknown = await new EventsService(db)
      .deleteSeries('s', { memberId: 'm-rl', isAdmin: false, rank: 'MEMBER' })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(events).toHaveLength(4);
    expect(audit).toHaveLength(0);
  });
});

describe('назначенный РЛ и финальные состояния', () => {
  const rl: EventsActor = { memberId: 'm-rl', rank: 'MEMBER', isAdmin: false };
  it('право РЛ редактировать свой ивент не позволяет переназначить РЛ', async () => {
    const { db, events, audit } = makeDb([{ id: 'e1' }]);
    await expect(
      new EventsService(db).update('e1', { raidLeadId: 'other' }, rl, 'MEMBER'),
    ).rejects.toThrow(ForbiddenException);
    expect(events[0].raidLeadId).toBe('m-rl');
    expect(audit).toHaveLength(0);
  });
  it('РЛ удаляет свой запланированный ивент, чужой остаётся без изменений', async () => {
    const { db, events, audit } = makeDb([{ id: 'own' }, { id: 'other', raidLeadId: 'other' }]);
    const service = new EventsService(db);
    await expect(service.deleteOne('other', rl)).rejects.toThrow(ForbiddenException);
    expect(events).toHaveLength(2);
    expect(audit).toHaveLength(0);
    await service.deleteOne('own', rl);
    expect(events.map((e) => e.id)).toEqual(['other']);
    expect(audit).toHaveLength(1);
  });
  it('РЛ не удаляет серию, в которой есть чужой ивент', async () => {
    const { db, events, audit } = makeDb([
      { id: 'own', seriesId: 's' },
      { id: 'other', seriesId: 's', raidLeadId: 'other' },
    ]);
    await expect(new EventsService(db).deleteSeries('s', rl)).rejects.toThrow(ForbiddenException);
    expect(events).toHaveLength(2);
    expect(audit).toHaveLength(0);
  });
  it('РЛ удаляет только полностью свою запланированную серию', async () => {
    const { db, events, audit } = makeDb([
      { id: 'own', seriesId: 's' },
      { id: 'other-series', seriesId: 'other', raidLeadId: 'other' },
    ]);
    expect(await new EventsService(db).deleteSeries('s', rl)).toEqual({ deleted: 1 });
    expect(events.map((e) => e.id)).toEqual(['other-series']);
    expect(audit).toHaveLength(1);
  });
  it.each(['FINALIZING', 'FINISHED', 'CANCELLED'])(
    'параметры %s не меняются даже Главой',
    async (status) => {
      const { db, events, audit } = makeDb([{ id: 'e1', status }]);
      await expect(
        new EventsService(db).update('e1', { place: 'Новое место' }, ACTOR, 'GUILD_LEADER'),
      ).rejects.toThrow(ConflictException);
      expect(events[0].place).toBeNull();
      expect(audit).toHaveLength(0);
    },
  );
});

describe('Атомарное создание', () => {
  it('сбой аудита откатывает одиночный ивент', async () => {
    const { db, events } = makeDb();
    db.auditLog.create = async () => {
      throw new Error('audit failed');
    };
    await expect(new EventsService(db).create(createBody(), ACTOR)).rejects.toThrow('audit failed');
    expect(events).toEqual([]);
  });
  it('сбой аудита откатывает всю ежедневную серию', async () => {
    const { db, events } = makeDb();
    db.auditLog.create = async () => {
      throw new Error('audit failed');
    };
    await expect(
      new EventsService(db).createSeries(
        { ...createBody(), repeat: 'DAILY', until: '2026-03-06T23:59:59Z' },
        ACTOR,
      ),
    ).rejects.toThrow('audit failed');
    expect(events).toEqual([]);
  });
  it('серия с окончанием до первого ивента не создаёт записей и аудита', async () => {
    const { db, events, audit } = makeDb();
    await expect(
      new EventsService(db).createSeries(
        { ...createBody(), repeat: 'DAILY', until: '2000-01-01' },
        ACTOR,
      ),
    ).rejects.toThrow('Проверьте название и параметры серии');
    expect(events).toEqual([]);
    expect(audit).toEqual([]);
  });
});

describe('Набор добровольного ивента (#353)', () => {
  const organizer: EventsActor = { memberId: 'm-rl', isAdmin: false, rank: 'MEMBER' };
  const officer: EventsActor = { memberId: 'm-leader', isAdmin: false, rank: 'OFFICER' };
  const player: EventsActor = { memberId: 'm-member', isAdmin: false, rank: 'MEMBER' };
  const other: EventsActor = { memberId: 'm-other', isAdmin: false, rank: 'MEMBER' };
  const voluntaryEvent = (overrides: Record<string, unknown> = {}) => ({
    id: 'ev',
    participation: 'VOLUNTARY' as const,
    dkpReward: 0,
    ...overrides,
  });

  it('самозапись при открытом наборе попадает в состав карточки', async () => {
    const { db, signups } = makeDb([voluntaryEvent()]);
    const service = new EventsService(db);
    await service.signup('ev', player);
    expect(signups).toHaveLength(1);
    const detail = await service.getOne('ev', 'm-member');
    expect(detail.signups).toMatchObject({
      takenCount: 1,
      limit: null,
      signupOpen: true,
      mySignup: true,
    });
    expect(detail.signups!.signups[0]).toMatchObject({ memberId: 'm-member', createdById: null });
  });

  it('карточка обязательного ивента не несёт состояния набора', async () => {
    const { db } = makeDb([{ id: 'ev' }]);
    expect((await new EventsService(db).getOne('ev')).signups).toBeNull();
  });

  it('самозапись к обязательному ивенту отклоняется 400', async () => {
    const { db } = makeDb([{ id: 'ev' }]);
    await expect(new EventsService(db).signup('ev', player)).rejects.toThrow(BadRequestException);
  });

  it('закрытый набор блокирует самозапись, но не выход из ручной записи', async () => {
    const { db, signups } = makeDb([voluntaryEvent({ signupOpen: false })]);
    const service = new EventsService(db);
    await expect(service.signup('ev', player)).rejects.toThrow('Набор закрыт');
    await service.addSignup('ev', { memberId: 'm-member' }, organizer);
    expect(signups).toHaveLength(1);
    await service.leave('ev', player);
    expect(signups).toHaveLength(0);
  });

  it('фактический старт закрывает самозапись и выход', async () => {
    const { db, signups } = makeDb([voluntaryEvent()]);
    const service = new EventsService(db);
    await service.signup('ev', player);
    await service.changeStatus('ev', { status: 'RUNNING' }, organizer);
    await expect(service.signup('ev', other)).rejects.toThrow(ConflictException);
    await expect(service.leave('ev', player)).rejects.toThrow(ConflictException);
    expect(signups).toHaveLength(1);
  });

  it('повторная заявка не занимает второе место', async () => {
    const { db, signups } = makeDb([voluntaryEvent({ signupLimit: 2 })]);
    const service = new EventsService(db);
    await service.signup('ev', player);
    await expect(service.signup('ev', player)).rejects.toThrow('уже записаны');
    expect(signups).toHaveLength(1);
  });

  it('самозапись и ручное добавление делят один лимит мест', async () => {
    const { db, signups } = makeDb([voluntaryEvent({ signupLimit: 2 })]);
    const service = new EventsService(db);
    await service.signup('ev', player);
    await service.addSignup('ev', { memberId: 'm-other' }, organizer);
    await expect(service.signup('ev', organizer)).rejects.toThrow('Места закончились');
    expect(signups).toHaveLength(2);
  });

  it('выход освобождает место без заявки на отсутствие', async () => {
    const { db, signups, audit } = makeDb([voluntaryEvent({ signupLimit: 1 })]);
    const service = new EventsService(db);
    await service.signup('ev', player);
    await service.leave('ev', player);
    expect(signups).toHaveLength(0);
    await service.signup('ev', other);
    expect(signups).toHaveLength(1);
    expect(audit.some((row) => row.action === 'ABSENCE_CREATE')).toBe(false);
  });

  it('выход без записи — 404', async () => {
    const { db } = makeDb([voluntaryEvent()]);
    await expect(new EventsService(db).leave('ev', player)).rejects.toThrow(NotFoundException);
  });

  it('набор открывают и закрывают организатор и офицер, рядовой — нет', async () => {
    const { db, events, audit } = makeDb([voluntaryEvent()]);
    const service = new EventsService(db);
    await service.setSignupOpen('ev', { open: false }, organizer);
    expect(events[0].signupOpen).toBe(false);
    await service.setSignupOpen('ev', { open: true }, officer);
    expect(events[0].signupOpen).toBe(true);
    expect(audit.map((row) => row.action)).toEqual(['EVENT_SIGNUP_STATE', 'EVENT_SIGNUP_STATE']);
    await expect(service.setSignupOpen('ev', { open: false }, other)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('ручной состав пишет аудит с ником участника', async () => {
    const { db, signups, audit } = makeDb([voluntaryEvent()]);
    const service = new EventsService(db);
    await service.addSignup('ev', { memberId: 'm-member' }, organizer);
    expect(signups[0]).toMatchObject({ memberId: 'm-member', createdById: 'm-rl' });
    await service.removeSignup('ev', 'm-member', officer);
    expect(signups).toHaveLength(0);
    expect(audit.map((row) => row.action)).toEqual(['EVENT_SIGNUP_ADD', 'EVENT_SIGNUP_REMOVE']);
    expect(audit[0]!.comment).toContain('m-member');
  });

  it('рядовой участник не меняет чужой состав', async () => {
    const { db } = makeDb([voluntaryEvent()]);
    const service = new EventsService(db);
    await expect(service.addSignup('ev', { memberId: 'm-member' }, other)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.removeSignup('ev', 'm-member', other)).rejects.toThrow(ForbiddenException);
  });

  it('заблокированного участника нельзя добавить в набор', async () => {
    const { db } = makeDb([voluntaryEvent()]);
    await expect(
      new EventsService(db).addSignup('ev', { memberId: 'm-blocked' }, organizer),
    ).rejects.toThrow('покинул гильдию');
  });

  it.each(['FINISHED', 'CANCELLED'])(
    'состав и набор ивента %s доступны только для чтения',
    async (status) => {
      const { db, signups } = makeDb([voluntaryEvent({ status })]);
      const service = new EventsService(db);
      await expect(service.addSignup('ev', { memberId: 'm-member' }, organizer)).rejects.toThrow(
        ConflictException,
      );
      await expect(service.removeSignup('ev', 'm-member', organizer)).rejects.toThrow(
        ConflictException,
      );
      await expect(service.setSignupOpen('ev', { open: false }, organizer)).rejects.toThrow(
        ConflictException,
      );
      expect(signups).toHaveLength(0);
    },
  );

  it('лимит набора меняется у добровольного и отклоняется у обязательного', async () => {
    const { db, events } = makeDb([voluntaryEvent(), { id: 'mand' }]);
    const service = new EventsService(db);
    await service.update('ev', { signupLimit: 20 }, organizer, 'MEMBER');
    expect(events.find((row) => row.id === 'ev')!.signupLimit).toBe(20);
    await service.update('ev', { signupLimit: null }, organizer, 'MEMBER');
    expect(events.find((row) => row.id === 'ev')!.signupLimit).toBeNull();
    await expect(
      service.update('mand', { signupLimit: 20 }, ACTOR, 'GUILD_LEADER'),
    ).rejects.toThrow(BadRequestException);
  });

  it('завершение добровольного не вызывает авто-отметки отсутствий (#352)', async () => {
    const { db, audit } = makeDb([voluntaryEvent()]);
    const service = new EventsService(db);
    let endedCalls = 0;
    service.onRaidEnded = async () => {
      endedCalls++;
      return 1;
    };
    await service.changeStatus('ev', { status: 'RUNNING' }, organizer);
    await service.changeStatus('ev', { status: 'FINISHED' }, organizer);
    expect(endedCalls).toBe(0);
    expect(audit.map((row) => row.action)).not.toContain('ABSENCE_AUTO_MARK');
  });

  it('окончание рейда обязательного по-прежнему вызывает авто-отметки (#352, регрессия)', async () => {
    const { db, events } = makeDb([{ id: 'e-1' }]);
    const service = new EventsService(db);
    let endedCalls = 0;
    service.onRaidEnded = async () => {
      endedCalls++;
      return 0;
    };
    await service.changeStatus('e-1', { status: 'RUNNING' }, ACTOR);
    await service.changeStatus('e-1', { status: 'FINISHED' }, ACTOR);
    expect(endedCalls).toBe(1);
    expect(events[0]!.status).toBe('FINALIZING');
  });
});
