import { z } from 'zod';
import { EVENT_MODES, EVENT_PARTICIPATIONS, EVENT_STATUSES } from './domain';
import { getGamePhase, type GamePhase, type GamePhaseConfig } from './game-time';

/**
 * Расписание ивентов (issue #8, план 2.1): схемы API и чистая логика —
 * генератор серий повторяющихся ивентов и разбивка интервала на фазы
 * игрового времени день/ночь для раскраски календаря.
 */

/** Назначение состава ивента. */
export const eventScopeSchema = z.object({
  scope: z.enum(['GUILD', 'KP', 'PACK']).default('GUILD'),
  kpId: z.string().min(1).nullable().default(null),
  packId: z.string().min(1).nullable().default(null),
});
export type EventScopeInput = z.infer<typeof eventScopeSchema>;

function validateEventScope(input: EventScopeInput, ctx: z.RefinementCtx) {
  if (
    (input.scope === 'GUILD' && (input.kpId || input.packId)) ||
    (input.scope === 'KP' && (!input.kpId || input.packId)) ||
    (input.scope === 'PACK' && (!input.kpId || !input.packId))
  )
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['scope'],
      message: 'Выберите состав и соответствующую группу',
    });
}

const createEventBaseSchema = z.object({
  ...eventScopeSchema.shape,
  name: z.string().trim().min(1).max(120),
  eventTypeId: z.string().min(1),
  mode: z.enum(EVENT_MODES),
  /** Режим участия (#351): без поля — обязательный ивент, как раньше. */
  participation: z.enum(EVENT_PARTICIPATIONS).default('MANDATORY'),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  dkpReward: z.int32().positive().optional(),
  raidLeadBonusPercent: z.number().int().min(0).max(100).optional(),
  raidLeadId: z.string().min(1).optional(),
  /** Лимит мест набора (#353) — только добровольным ивентам, без поля безлимит. */
  signupLimit: z.int32().positive().optional(),
  /** Открытость набора при создании (#354) — только добровольным, без поля набор открыт. */
  signupOpen: z.boolean().optional(),
  place: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
});

/**
 * Правила режима участия (issue #351): добровольный ивент — только единичный
 * для всей гильдии, без платы ДКП; организатором становится создатель
 * (сервис подставляет его в raidLeadId). Обязательный ивент требует плату
 * и РЛ, как раньше.
 */
function validateParticipation(
  input: {
    participation: 'MANDATORY' | 'VOLUNTARY';
    scope: EventScopeInput['scope'];
    dkpReward?: number;
    raidLeadBonusPercent?: number;
    raidLeadId?: string;
    signupLimit?: number;
    signupOpen?: boolean;
  },
  ctx: z.RefinementCtx,
) {
  if (input.participation === 'VOLUNTARY') {
    if (input.scope !== 'GUILD')
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scope'],
        message: 'Добровольный ивент — только для всей гильдии',
      });
    if (input.dkpReward !== undefined)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dkpReward'],
        message: 'У добровольного ивента нет платы ДКП',
      });
    if (input.raidLeadBonusPercent !== undefined)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['raidLeadBonusPercent'],
        message: 'У добровольного ивента нет бонуса РЛ',
      });
  } else {
    if (input.signupLimit !== undefined)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['signupLimit'],
        message: 'Лимит набора есть только у добровольного ивента',
      });
    if (input.signupOpen !== undefined)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['signupOpen'],
        message: 'Открытость набора есть только у добровольного ивента',
      });
    if (input.dkpReward === undefined)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dkpReward'],
        message: 'Укажите положительную целую плату ДКП',
      });
    if (!input.raidLeadId)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['raidLeadId'],
        message: 'Укажите рейд-лида',
      });
  }
}

export const createEventApiSchema = createEventBaseSchema
  .superRefine(validateEventScope)
  .superRefine(validateParticipation);
export type CreateEventApiInput = z.infer<typeof createEventApiSchema>;

/**
 * Редактирование ивента: API разрешает менять плату ДКП только до запуска.
 */
export const updateEventSchema = z.object({
  ...eventScopeSchema.partial().shape,
  // PATCH не должен применять default GUILD при отсутствии scope (Zod 4).
  scope: eventScopeSchema.shape.scope.removeDefault().optional(),
  kpId: eventScopeSchema.shape.kpId.removeDefault().optional(),
  packId: eventScopeSchema.shape.packId.removeDefault().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  eventTypeId: z.string().min(1).optional(),
  mode: z.enum(EVENT_MODES).optional(),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date().optional(),
  dkpReward: createEventBaseSchema.shape.dkpReward.optional(),
  raidLeadId: z.string().min(1).optional(),
  /** Лимит набора добровольного ивента (#353): null — снять ограничение. */
  signupLimit: z.int32().positive().nullable().optional(),
  place: z.string().max(200).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});
export type UpdateEventInput = z.infer<typeof updateEventSchema>;

/** Смена статуса: planned → running → finished / cancelled (план 2.1). */
export const EVENT_TRANSITIONS: Record<string, readonly string[]> = {
  PLANNED: ['RUNNING', 'CANCELLED'],
  RUNNING: ['FINISHED', 'CANCELLED'],
  FINISHED: [],
  CANCELLED: [],
};

export const changeEventStatusSchema = z.object({
  status: z.enum(EVENT_STATUSES),
});
export type ChangeEventStatusInput = z.infer<typeof changeEventStatusSchema>;

/** Фильтры списка/календаря: период, тип, режим. */
export const eventsQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  eventTypeId: z.string().optional(),
  mode: z.enum(EVENT_MODES).optional(),
});
export type EventsQuery = z.infer<typeof eventsQuerySchema>;

/**
 * Серия по шаблону (план 2.1): «каждый вт и чт в 20:00 × 4 недели».
 * Дни недели — 0=вс…6=сб (как Date#getDay), время — минуты от полуночи
 * в таймзоне гильдии не нужны: клиент шлёт готовые UTC-интервалы первого
 * ивента, серия сдвигает их на недели.
 */
export const createEventSeriesSchema = createEventBaseSchema
  .extend({
    repeat: z.enum(['DAILY', 'WEEKLY']),
    until: z.coerce.date(),
    /** Дни недели UTC. При пустом выборе еженедельно в день первого ивента. */
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
  })
  .superRefine(validateEventScope)
  .superRefine(validateParticipation)
  .refine((input) => input.participation === 'MANDATORY', {
    message: 'Серия доступна только обязательным ивентам',
    path: ['participation'],
  })
  .refine((input) => input.until >= input.startsAt, {
    message: 'Дата окончания серии раньше первого ивента',
    path: ['until'],
  });
export type CreateEventSeriesInput = z.infer<typeof createEventSeriesSchema>;

/** Технический предел объёма одного запроса; не ограничивает даты будущих серий. */
export const MAX_SERIES_OCCURRENCES = 1000;
export function generateSeriesEvents(
  input: CreateEventSeriesInput,
): Array<Pick<CreateEventApiInput, 'startsAt' | 'endsAt'>> {
  const duration = +input.endsAt - +input.startsAt;
  if (duration <= 0) throw new Error('Ивент должен заканчиваться позже начала');
  if (input.until < input.startsAt) throw new Error('Дата окончания серии раньше первого ивента');
  const days = Math.floor((+input.until - +input.startsAt) / 86400000);
  if (days > MAX_SERIES_OCCURRENCES * 7)
    throw new RangeError('Слишком много событий. Разбейте серию на части (до 1000 за запрос).');
  const weekdays = new Set(input.weekdays.length ? input.weekdays : [input.startsAt.getUTCDay()]);
  const events: Array<{ startsAt: Date; endsAt: Date }> = [];
  for (let day = 0; day <= days; day++) {
    const startsAt = new Date(+input.startsAt + day * 86400000);
    if (day > 0 && input.repeat === 'WEEKLY' && !weekdays.has(startsAt.getUTCDay())) continue;
    events.push({ startsAt, endsAt: new Date(+startsAt + duration) });
    if (events.length > MAX_SERIES_OCCURRENCES)
      throw new RangeError('Слишком много событий. Разбейте серию на части (до 1000 за запрос).');
  }
  return events;
}

/** Отрезок интервала в одной фазе игрового времени — для раскраски календаря. */
export interface PhaseSegment {
  phase: GamePhase;
  startsAt: Date;
  endsAt: Date;
}

/**
 * Разбивка интервала ивента на сегменты день/ночь (план 2.1): ивент,
 * накрывающий несколько фаз, сегментирован. Первый и последний сегменты
 * обрезаются границами ивента. Чистая функция для UI и тестов.
 *
 * Фазы известны только с якоря цикла: интервал до якоря не даёт сегментов,
 * пересекающий якорь считается от якоря — настройка «якорь в будущем»
 * не должна ронять карточку ивента (#133).
 */
export function splitIntoPhaseSegments(
  startsAt: Date,
  endsAt: Date,
  config: GamePhaseConfig,
): PhaseSegment[] {
  if (endsAt.getTime() <= startsAt.getTime()) {
    return [];
  }

  const from = Math.max(startsAt.getTime(), config.anchor.getTime());
  if (from >= endsAt.getTime()) {
    return [];
  }

  const segments: PhaseSegment[] = [];
  let cursor = new Date(from);

  while (cursor.getTime() < endsAt.getTime()) {
    const { phase, switchesAt } = getGamePhase(cursor, config);
    const segmentEnd = new Date(Math.min(switchesAt.getTime(), endsAt.getTime()));
    segments.push({ phase, startsAt: cursor, endsAt: segmentEnd });
    cursor = segmentEnd;
  }

  return segments;
}

/** Запись набора добровольного ивента (#353) — отдельно от посещаемости. */
export interface EventSignupRow {
  id: string;
  memberId: string;
  nickname: string;
  /** Кто добавил вручную; null — самозапись игрока. */
  createdById: string | null;
  createdAt: string;
}

/** Состояние набора для карточки добровольного ивента (#353). */
export interface EventSignupState {
  signups: EventSignupRow[];
  takenCount: number;
  limit: number | null;
  signupOpen: boolean;
  mySignup: boolean;
}

/** Открытие/закрытие набора организатором или офицером (#353). */
export const eventSignupOpenSchema = z.object({ open: z.boolean() });
export type EventSignupOpenInput = z.infer<typeof eventSignupOpenSchema>;

/** Ручное добавление участника в набор (#353). */
export const addEventSignupSchema = z.object({ memberId: z.string().min(1) });
export type AddEventSignupInput = z.infer<typeof addEventSignupSchema>;
