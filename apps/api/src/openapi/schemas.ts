import * as shared from '@dkp/shared';
import { z } from 'zod';
import type { ReferenceObject, SchemaObject } from '@nestjs/swagger';

export const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
export const str: SchemaObject = { type: 'string' };
export const num: SchemaObject = { type: 'integer' };
const date: SchemaObject = { type: 'string', format: 'date-time' };
const nullable = (schema: SchemaObject): SchemaObject => ({ ...schema, nullable: true });
export const array = (items: SchemaObject | ReferenceObject): SchemaObject => ({
  type: 'array',
  items,
});
export const object = (
  properties: Record<string, SchemaObject | ReferenceObject>,
  required = Object.keys(properties),
): SchemaObject => ({ type: 'object', properties, required });
const enumeration = (values: readonly string[]): SchemaObject => ({
  type: 'string',
  enum: [...values],
});

/** Схемы входа строятся из той же валидации, которую используют сервисы. */
const inputs: Record<string, unknown> = {
  OrgCreateKp: shared.orgCreateKpSchema,
  OrgEditKp: shared.orgEditKpSchema,
  OrgCreatePack: shared.orgCreatePackSchema,
  OrgMoveMember: shared.orgMoveMemberSchema,
  OrgMovePack: shared.orgMovePackSchema,
  OrgLeader: shared.orgLeaderSchema,
  CreateMember: shared.createMemberSchema,
  ChangeRank: shared.changeRankSchema,
  BlockMember: shared.blockMemberSchema,
  RosterQuery: shared.rosterQuerySchema,
  CreateLinkRequest: shared.createLinkRequestSchema,
  SessionUser: shared.sessionUserSchema,
  CreateEvent: shared.createEventApiSchema,
  UpdateEvent: shared.updateEventSchema,
  CreateEventSeries: shared.createEventSeriesSchema,
  ChangeEventStatus: shared.changeEventStatusSchema,
  EventSignupOpen: shared.eventSignupOpenSchema,
  EventSignupAdd: shared.addEventSignupSchema,
  EventsQuery: shared.eventsQuerySchema,
  WeekQuery: shared.weekQuerySchema,
  StatisticsQuery: shared.statisticsQuerySchema,
  StatisticsFilterOptions: shared.statisticsFilterOptionsSchema,
  StatisticsReport: shared.statisticsReportSchema,
  AttendanceReport: shared.attendanceReportSchema,
  ActivityReport: shared.activityReportSchema,
  DkpStatisticsReport: shared.dkpStatisticsReportSchema,
  LootStatisticsReport: shared.lootStatisticsReportSchema,
  GearScoreStatisticsReport: shared.gearScoreStatisticsReportSchema,
  AuctionsQuery: shared.auctionsQuerySchema,
  AbsencesQuery: shared.absencesQuerySchema,
  ItemsQuery: shared.itemsQuerySchema,
  RulesVersionsQuery: shared.rulesVersionsQuerySchema,
  ParticipationInput: shared.participationInputSchema,
  SubmitCheckIn: shared.submitCheckInSchema,
  ManualCheckIn: shared.manualCheckInSchema,
  ManualDkp: shared.manualDkpSchema,
  ApplyEventSummary: shared.applyEventSummarySchema,
  CreateAbsence: shared.createAbsenceSchema,
  DkpQuery: shared.dkpQuerySchema,
  AdminDkpGrant: shared.adminDkpGrantSchema,
  AuditQuery: shared.auditQuerySchema,
  UpdateOwnProfile: shared.updateOwnProfileSchema,
  AddGearScore: shared.addGearScoreSchema,
  UpdateRules: shared.updateRulesSchema,
  RestoreRules: shared.restoreRulesSchema,
  GameTimeSettings: shared.gameTimeSettingsSchema,
  CreateDrop: shared.createDropSchema,
  CreateLot: shared.createLotSchema,
  CreateStandaloneLot: shared.createStandaloneLotSchema,
  PlaceBid: shared.placeBidSchema,
  ExtendLot: shared.extendLotSchema,
  CancelLot: shared.cancelLotSchema,
  RestartLot: shared.restartLotSchema,
  CloseLotEarly: shared.closeLotEarlySchema,
  AssignWinner: shared.assignWinnerSchema,
  ConfirmLotHandoff: shared.confirmLotHandoffSchema,
  LootLogQuery: shared.lootLogQuerySchema,
  ItemInput: shared.itemInputSchema,
  UpdateItemInput: shared.itemUpdateInputSchema,
  RemoveItemInput: shared.itemRemoveInputSchema,
};
// Не разворачиваем union всех Zod-типов shared в типах конвертера.
function convert(schema: unknown): SchemaObject {
  return z.toJSONSchema(schema as z.ZodType, {
    target: 'openapi-3.0',
    io: 'input',
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === 'date') {
        jsonSchema.type = 'string';
        jsonSchema.format = 'date-time';
      }
    },
  }) as SchemaObject;
}
const generated = Object.fromEntries(
  Object.entries(inputs).map(([name, schema]) => {
    const converted = convert(schema);
    // Zod refinements не представимы автоматически в JSON Schema.
    const weapons = converted.properties?.weapons as SchemaObject | undefined;
    if (weapons) {
      weapons.uniqueItems = true;
      weapons.description = 'Два разных оружия RU-сервера.';
      weapons.example = [shared.WEAPONS[0], shared.WEAPONS[1]];
    }
    return [name, converted];
  }),
);
const rank = enumeration(shared.RANKS);
const role = nullable(enumeration(shared.COMBAT_ROLES));
const weapons = {
  ...array(enumeration(shared.WEAPONS)),
  description: 'У старых записей возможен пустой массив.',
  example: [shared.WEAPONS[0], shared.WEAPONS[1]],
};
const roster = {
  id: str,
  nickname: str,
  rank,
  combatRole: role,
  weapons,
  discord: nullable(str),
  avatar: nullable(enumeration(shared.AVATARS)),
  avatarColor: nullable(enumeration(shared.AVATAR_COLORS)),
};
const event = {
  seriesId: nullable(str),
  scope: enumeration(['GUILD', 'KP', 'PACK']),
  kpId: nullable(str),
  packId: nullable(str),
  scopeName: str,
  name: str,
  id: str,
  eventTypeId: str,
  eventTypeName: str,
  mode: enumeration(shared.EVENT_MODES),
  participation: {
    ...enumeration(shared.EVENT_PARTICIPATIONS),
    description:
      'Режим участия (#351): MANDATORY — обязательный (посещаемость и ДКП), VOLUNTARY — добровольный с открытым набором. Фиксируется при создании.',
  },
  status: enumeration(shared.EVENT_STATUSES),
  startsAt: date,
  endsAt: date,
  dkpReward: num,
  raidLeadId: str,
  creatorId: nullable(str),
  raidLeadName: str,
  place: nullable(str),
  notes: nullable(str),
};
const entry = {
  id: str,
  type: enumeration(shared.DKP_ENTRY_TYPES),
  amount: num,
  comment: nullable(str),
  eventId: nullable(str),
  createdAt: date,
};
const window = {
  phase: enumeration(['START', 'END']),
  windowState: enumeration(['NOT_OPEN_YET', 'ACTIVE', 'CLOSED']),
};
const settings = Object.fromEntries(
  Object.entries(shared.SETTINGS_REGISTRY).map(([key, meta]) => [
    key,
    { ...convert(meta.schema), description: meta.label },
  ]),
);

/** Статус лота: с победителем лот ждёт выдачи предмета, пока её не подтвердят (#388). */
const lotStatus = (): SchemaObject => ({
  ...enumeration(shared.LOT_STATUSES),
  description:
    'OPEN — торги идут; PENDING_HANDOFF — победитель определён, предмет ждёт выдачи; ' +
    'CLOSED — завершён (выдан либо закрывшись без победителя); CANCELLED — отменён.',
});

export const schemas: Record<string, SchemaObject> = {
  ...generated,
  WeekEvent: object({
    ...event,
    invitedCount: num,
    attendingCount: num,
    canDecline: { type: 'boolean' },
  }),
  EventRosterMember: object(
    {
      id: str,
      avatar: nullable(enumeration(shared.AVATARS)),
      avatarColor: nullable(enumeration(shared.AVATAR_COLORS)),
      nickname: str,
      rank: enumeration(shared.RANKS),
      weapons: array(enumeration(shared.WEAPONS)),
      combatRole: nullable(enumeration(shared.COMBAT_ROLES)),
      packId: nullable(str),
      packName: nullable(str),
      kpId: nullable(str),
      kpName: nullable(str),
      gearScore: nullable({ type: 'number' }),
      gearScoreStale: { type: 'boolean' },
      attending: { type: 'boolean' },
    },
    [
      'id',
      'avatar',
      'avatarColor',
      'nickname',
      'rank',
      'weapons',
      'combatRole',
      'packId',
      'packName',
      'kpId',
      'kpName',
      'gearScore',
      'attending',
    ],
  ),
  Participation: object({
    invited: { type: 'boolean' },
    attending: { type: 'boolean' },
    canDecline: { type: 'boolean' },
    canAttend: { type: 'boolean' },
    deadlineAt: date,
    absences: array(object({ id: str, dateFrom: date, dateTo: date, reason: str })),
  }),
  DashboardTeamMember: object(
    {
      id: str,
      avatar: nullable(enumeration(shared.AVATARS)),
      avatarColor: nullable(enumeration(shared.AVATAR_COLORS)),
      nickname: str,
      rank,
      combatRole: role,
      weapons,
      leader: { type: 'boolean' },
      gearScore: nullable(num),
      gearScoreStale: { type: 'boolean' },
    },
    ['id', 'nickname', 'rank', 'combatRole', 'weapons', 'leader'],
  ),
  Dashboard: object({
    generatedAt: date,
    events: array(ref('Event')),
    team: nullable(object({ id: str, name: str, members: array(ref('DashboardTeamMember')) })),
    auction: { allOf: [ref('DashboardMyAuction')], nullable: true },
    audit: { ...array(ref('AuditEntry')), nullable: true },
    gameTime: nullable(
      object({ gameTimeAnchor: date, gameTimeDayMinutes: num, gameTimeNightMinutes: num }),
    ),
  }),
  Ok: object({ ok: { type: 'boolean', enum: [true] } }),
  AuctionLot: object({
    id: str,
    status: lotStatus(),
    property: nullable(str),
    startPrice: num,
    step: num,
    timerKind: {
      ...enumeration(['FIRST_BID', 'OPENING']),
      description:
        'FIRST_BID — живая раздача, таймер торгов от первой ставки; OPENING — длинный лот от открытия.',
    },
    durationSec: num,
    antiSnipeSec: num,
    antiSnipeExtendSec: {
      ...num,
      description:
        'Продление окончания при ставке в окне анти-снайпа; окно и продление независимы (план 6, п. 4).',
    },
    noBidTimeoutSec: nullable(num),
    markupPct: num,
    discountPct: {
      ...num,
      description:
        'Скидка за предпочитаемый предмет, зафиксированная при создании лота (решение 18).',
    },
    firstBidAt: nullable(date),
    endsAt: nullable(date),
    createdAt: date,
  }),
  AuctionTopBid: object({
    memberId: str,
    memberName: str,
    amount: num,
    fullCost: num,
  }),
  AuctionListRow: object({
    id: str,
    status: {
      ...lotStatus(),
      description:
        'Вкладка «Завершённые» (status=CLOSED в запросе) возвращает и PENDING_HANDOFF, и CLOSED — ' +
        'ожидающие выдачи первыми.',
    },
    itemName: str,
    property: nullable(str),
    rarity: nullable(str),
    targetRoles: array(enumeration(['ALL', 'DPS', 'HEALER', 'TANK'])),
    startPrice: num,
    step: num,
    markupPct: num,
    discountPct: num,
    myPreferred: {
      ...{ type: 'boolean' },
      description:
        'Предмет лота — предпочитаемый просматривающим на момент создания лота (снимок, решение 18).',
    },
    myCombatRole: role,
    timerKind: enumeration(['FIRST_BID', 'OPENING']),
    antiSnipeSec: num,
    antiSnipeExtendSec: num,
    noBidTimeoutSec: nullable(num),
    firstBidAt: nullable(date),
    endsAt: nullable(date),
    createdAt: date,
    topBid: { allOf: [ref('AuctionTopBid')], nullable: true },
    myBid: nullable(
      object({
        amount: num,
        leading: {
          ...{ type: 'boolean' },
          description: 'true — ставка просматривающего сейчас ведущая.',
        },
      }),
    ),
    winner: {
      ...ref('LotAward'),
      nullable: true,
      description:
        'Победитель после окончания торгов; null — торги идут, лот без победителя или отменён.',
    },
  }),
  AuctionListPage: object({ entries: array(ref('AuctionListRow')), total: num }),
  DashboardMyAuction: object({
    lotId: str,
    itemName: str,
    rarity: nullable(str),
    status: lotStatus(),
    endsAt: nullable(date),
    topBid: nullable(object({ amount: num, memberName: str })),
  }),
  WalletLot: object({
    lotId: str,
    itemName: str,
    fullCost: {
      ...num,
      description:
        'Ожидаемое списание — полная стоимость ведущей ставки (наценка и скидка внутри).',
    },
    endsAt: nullable(date),
  }),
  MemberWallet: object({
    balance: {
      ...num,
      description: 'Фактическая сумма append-only журнала ДКП; ставки не списывают заранее.',
    },
    frozen: {
      ...num,
      description:
        'Ожидаемые списания: сумма полных стоимостей ведущих ставок на открытых лотах, где игрок ведёт.',
    },
    available: {
      ...num,
      description: 'balance − frozen — предел полной стоимости новой ставки.',
    },
    lots: array(ref('WalletLot')),
  }),
  LootDrop: object({
    id: str,
    eventId: str,
    itemId: str,
    itemName: str,
    rarity: nullable(str),
    slot: nullable(str),
    targetRoles: array(enumeration(['ALL', 'DPS', 'HEALER', 'TANK'])),
    createdAt: date,
    lot: { ...ref('AuctionLot'), nullable: true } as SchemaObject,
  }),
  LotDefaults: object({
    startPrice: num,
    step: num,
    markupPct: num,
    discountPct: num,
    live: object({
      durationValue: { type: 'number' },
      durationUnit: enumeration(['MINUTES']),
      antiSnipeSec: num,
      antiSnipeExtendSec: num,
      noBidTimeoutSec: num,
    }),
    long: object({
      durationValue: { type: 'number' },
      durationUnit: enumeration(['DAYS']),
      antiSnipeSec: num,
      antiSnipeExtendSec: num,
    }),
  }),
  Bid: object({
    id: str,
    auctionId: str,
    memberId: str,
    memberName: str,
    amount: num,
    fullCost: {
      ...num,
      description:
        'Полная стоимость с применимой наценкой, округлённая вверх; заморожена, пока ставка лидирует (план 6, п. 5).',
    },
    markupPct: {
      ...num,
      description: 'Применённая наценка «чужому» классу, % (0 — «родной» класс).',
    },
    discountPct: {
      ...num,
      description:
        'Применённая скидка за предпочитаемый предмет, % (0 — не предпочитался на момент создания лота).',
    },
    createdAt: date,
  }),
  PlaceBidResult: object({
    bid: ref('Bid'),
    endsAt: {
      ...nullable(date),
      description:
        'Окончание торгов после ставки: запуск таймера живой раздачи или продление анти-снайпа.',
    },
  }),
  LotAward: object({
    memberId: str,
    memberName: str,
    finalPrice: num,
    markupPct: {
      ...num,
      description: 'Наценка в цене выдачи: 0 — «родной» класс или ручное назначение.',
    },
    discountPct: {
      ...num,
      description: 'Скидка за предпочитаемый предмет в цене выдачи: 0 — не предпочитался.',
    },
    handedOffAt: {
      ...nullable(date),
      description:
        'Время подтверждённой передачи предмета (#388). null — предмет ещё не передан либо ' +
        'выдача выполнена до появления отметки: исторические данные не дополняются.',
    },
    handedOffBy: {
      ...nullable(str),
      description:
        'Кто подтвердил выдачу: ник члена гильдии или «Администратор». null — см. handedOffAt.',
    },
  }),
  LotManageResult: object({
    lot: ref('AuctionLot'),
    winner: {
      ...ref('LotAward'),
      nullable: true,
      description:
        'Победитель после действия; null — лот без победителя или отменён. ' +
        'Лот с победителем после назначения или досрочного завершения ждёт выдачи (#388).',
    },
    refund: {
      ...nullable(object({ memberId: str, memberName: str, amount: num })),
      description: 'Возврат прежнему победителю при ручной смене (план 6, п. 8).',
    },
    repeated: {
      type: 'boolean',
      description: 'Повтор уже применённого запроса — данные не менялись.',
    },
  }),
  LotHandoffResult: object({
    lot: ref('AuctionLot'),
    winner: {
      ...ref('LotAward'),
      nullable: true,
      description: 'Победитель с отметкой о передаче предмета; null — лот без выдачи.',
    },
    repeated: {
      type: 'boolean',
      description:
        'Повтор уже выполненного подтверждения (повторное нажатие или второй оператор) — данные не менялись.',
    },
  }),
  Id: object({ id: str }),
  Error: object(
    {
      statusCode: num,
      message: { oneOf: [str, array(str)] },
      error: str,
      errors: array(
        object({
          path: array({ oneOf: [str, num] }),
          code: str,
          message: { oneOf: [str, array(str)] },
        }),
      ),
    },
    ['statusCode', 'message'],
  ),
  Health: object({
    status: { type: 'string', enum: ['ok'] },
    db: enumeration(['up', 'down']),
    uptime: { type: 'number' },
  }),
  CombatRoles: object(
    Object.fromEntries(
      shared.COMBAT_ROLES.map((key) => [
        key,
        { type: 'string', enum: [shared.COMBAT_ROLE_LABELS[key]] },
      ]),
    ),
  ),
  Me: object({ user: ref('SessionUser') }),
  AdminLogin: object({ login: str, password: { type: 'string', format: 'password' } }, []),
  LoginResult: object({ ok: { type: 'boolean' } }),
  TestLogin: object({ username: { type: 'string', description: 'Имя начинается с test-.' } }, []),
  TestLoginResult: object({ ok: { type: 'boolean' }, error: str }, ['ok']),
  ScreenshotUpload: object({ file: { type: 'string', format: 'binary' } }),
  MyLinkRequest: object({
    request: { type: 'object', allOf: [ref('LinkRequest')], nullable: true },
  }),
  LinkRequest: object(
    {
      id: str,
      nickname: str,
      combatRole: role,
      weapons,
      gearScore: nullable(num),
      screenshotIds: array({ type: 'string', format: 'uuid' }),
      createdAt: date,
      user: object({ username: str }),
    },
    ['id', 'nickname', 'combatRole', 'weapons', 'gearScore', 'screenshotIds', 'createdAt'],
  ),
  RosterMember: object(roster),
  BlockedMember: object({ ...roster, blockedAt: date }),
  Member: object({
    id: str,
    nickname: str,
    rank,
    combatRole: role,
    weapons,
    userId: nullable(str),
    packId: nullable(str),
    createdAt: date,
  }),
  Event: object(event),
  EventSignupRow: object({
    id: str,
    memberId: str,
    nickname: str,
    createdById: {
      ...nullable(str),
      description: 'Кто добавил вручную; null — самозапись игрока (#353).',
    },
    createdAt: date,
  }),
  EventSignupState: object({
    signups: array(ref('EventSignupRow')),
    takenCount: num,
    limit: { ...nullable(num), description: 'Лимит мест набора; null — без ограничения (#353).' },
    signupOpen: { type: 'boolean' },
    mySignup: { type: 'boolean' },
  }),
  EventDetail: object({
    ...event,
    signupLimit: {
      ...nullable(num),
      description: 'Лимит мест набора добровольного ивента (#353); null — без ограничения.',
    },
    signupOpen: {
      type: 'boolean',
      description: 'Открытость набора добровольного ивента (#353).',
    },
    signups: {
      ...({ ...ref('EventSignupState'), nullable: true } as SchemaObject),
      description:
        'Состояние набора (#353): состав, занятые места, лимит и участие просматривающего; null — обязательный ивент.',
    },
  }),
  EventStatus: object({ id: str, status: enumeration(shared.EVENT_STATUSES) }),
  CreatedSeries: object({ seriesId: str, created: num }),
  DeletedSeries: object({ deleted: num }),
  PlayerCheckIn: object({ ...window, choices: array(str), status: str }),
  RaidLeadCheckIn: object({
    ...window,
    code: str,
    windowOpensAt: nullable(date),
    windowClosesAt: nullable(date),
  }),
  CheckInResult: object({ result: enumeration(['PASSED', 'FAILED']) }),
  EventSummaryApplied: object({
    ok: { type: 'boolean', enum: [true] },
    applied: num,
    repeated: { type: 'boolean' },
    /** Ивент в «Подведении итогов» стал «Завершён» этим запросом (#399). */
    finished: { type: 'boolean' },
  }),
  ChecklistRow: object({
    automaticStatus: enumeration(shared.ATTENDANCE_STATUSES),
    statusIsManual: { type: 'boolean' },
    hasExcusedAbsence: { type: 'boolean' },
    memberId: str,
    memberName: str,
    attendanceStatus: nullable(str),
    checkinStart: str,
    checkinEnd: str,
    dkpEarned: num,
  }),
  AbsenceCandidate: object({ id: str, nickname: str }),
  Absence: object({
    id: str,
    eventId: nullable(str),
    eventName: nullable(str),
    memberId: str,
    memberName: str,
    dateFrom: date,
    dateTo: date,
    allDay: { type: 'boolean' },
    reason: str,
    status: str,
    seenBy: array(str),
  }),
  AbsencePage: object({ entries: array(ref('Absence')), total: num }),
  EventAbsence: object({
    id: str,
    memberId: str,
    memberName: str,
    reason: nullable(str),
    canMarkSeen: { type: 'boolean' },
    seenBy: array(str),
  }),
  DkpEntry: object({ ...entry, memberId: str, memberName: str }),
  DkpPage: object({ entries: array(ref('DkpEntry')), total: num }),
  Balance: object({ memberId: str, memberName: str, balance: num }),
  AuditEntry: object({
    id: str,
    actorMemberId: nullable(str),
    actorName: nullable(str),
    action: str,
    entityType: str,
    entityId: str,
    comment: nullable(str),
    createdAt: date,
  }),
  AuditPage: object({ entries: array(ref('AuditEntry')), total: num }),
  ProfileLoot: object({
    awardId: str,
    lotId: str,
    itemName: str,
    rarity: nullable(str),
    finalPrice: { ...num, description: 'Фактическое списание из журнала ДКП.' },
    markupPct: num,
    discountPct: num,
    eventId: { ...nullable(str), description: 'null — лот вне ивента (#137).' },
    eventName: nullable(str),
    eventStartsAt: nullable(date),
    createdAt: date,
    lotStatus: lotStatus(),
    handedOffAt: {
      ...nullable(date),
      description:
        'Время подтверждённой передачи предмета (#388); null — предмет ждёт выдачи ' +
        'либо выдача выполнена до появления отметки.',
    },
  }),
  Profile: object(
    {
      ...roster,
      timeZone: str,
      primeTime: array(object({ weekday: num, fromMinute: num, toMinute: num })),
      preferredItem: {
        ...nullable(object({ id: str, name: str })),
        description:
          'Предпочитаемый предмет (план 2.4): null — не выбран; даёт скидку при победе в лоте.',
      },
      preferredItemChangedAt: {
        ...nullable(date),
        description: 'Последняя смена предпочитаемого предмета — кулдаун (план 2.5, решение 18).',
      },
      preferredArchbossItem: {
        ...nullable(object({ id: str, name: str })),
        description:
          'Желаемое архибосс-оружие (#208): null — не выбрано; скидка — как у обычного пожелания.',
      },
      preferredArchbossItemChangedAt: {
        ...nullable(date),
        description: 'Последняя смена архибосс-оружия — свой кулдаун (#208).',
      },
      combatRoleChangedAt: {
        ...nullable(date),
        description: 'Последняя смена боевой роли — кулдаун (план 2.5, решение 18).',
      },
      balance: num,
      recentEntries: { ...array(object(entry)), maxItems: 10 },
      loot: {
        ...array(ref('ProfileLoot')),
        maxItems: shared.PROFILE_LOOT_LIMIT,
        description: 'Полученный лут (план 2.5): свежие выдачи сверху.',
      },
      lootTotal: num,
      gearScore: {
        ...nullable(
          object({
            value: num,
            screenshotIds: array({ type: 'string', format: 'uuid' }),
            createdAt: date,
            stale: { type: 'boolean' },
          }),
        ),
        description:
          'Поле отсутствует у пользователей без права на GS. У владельца и Главы/Админа — последняя запись либо null.',
      },
    },
    [
      ...Object.keys(roster),
      'timeZone',
      'primeTime',
      'preferredItem',
      'preferredItemChangedAt',
      'combatRoleChangedAt',
      'balance',
      'recentEntries',
      'loot',
      'lootTotal',
    ],
  ),
  LootLogRow: object({
    awardId: str,
    lotId: str,
    itemId: str,
    itemName: str,
    rarity: nullable(str),
    winnerId: str,
    winnerName: str,
    finalPrice: { ...num, description: 'Фактическое списание из журнала ДКП.' },
    markupPct: num,
    discountPct: num,
    eventId: { ...nullable(str), description: 'null — лот вне ивента (#137).' },
    eventName: nullable(str),
    eventStartsAt: nullable(date),
    createdAt: date,
    lotStatus: lotStatus(),
    handedOffAt: {
      ...nullable(date),
      description:
        'Время подтверждённой передачи предмета (#388); null — предмет ждёт выдачи ' +
        'либо выдача выполнена до появления отметки.',
    },
  }),
  LootLogPage: object({ entries: array(ref('LootLogRow')), total: num }),
  RulesPage: object({
    slug: enumeration(shared.RULES_SLUGS),
    title: str,
    contentMd: str,
    version: num,
    updatedAt: date,
  }),
  RulesVersionSummary: object({ version: num, createdAt: date }),
  RulesVersionPage: object({ entries: array(ref('RulesVersionSummary')), total: num }),
  RulesVersion: object({
    id: str,
    pageSlug: enumeration(shared.RULES_SLUGS),
    contentMd: str,
    version: num,
    createdAt: date,
  }),
  DiscordChannels: object({
    announcements: nullable(str),
    reminders: nullable(str),
    absences: nullable(str),
    lots: nullable(str),
  }),
  DiscordSettings: object({ channels: ref('DiscordChannels'), configured: { type: 'boolean' } }),
  DiscordSettingsUpdate: object(
    {
      channels: ref('DiscordChannels'),
      absenceAccessConfirmed: {
        type: 'boolean',
        description:
          'Необязательное поле: игнорируется. Канал отсутствий может быть общим, подтверждение закрытости не требуется.',
      },
      reason: str,
    },
    ['channels', 'reason'],
  ),
  DiscordTest: object({ id: str }),
  DiscordTestStatus: object({ status: str, lastError: nullable(str) }),
  Settings: object(settings),
  UpdateSettings: { ...object(settings, []), additionalProperties: false },
  GuildGameTime: object({
    ...generated.GameTimeSettings.properties,
    id: str,
    name: str,
    createdAt: date,
  }),
  EventType: object({ id: str, name: str }),
  EventTypeInput: object({
    name: {
      type: 'string',
      minLength: 2,
      maxLength: 40,
      description: 'После удаления пробелов по краям.',
    },
  }),
  Item: object({
    id: str,
    name: str,
    rarity: { ...str, nullable: true },
    slot: { ...str, nullable: true },
    isArchboss: {
      type: 'boolean',
      description:
        'Отметка «Архибосс» (#208): оружие Архибоссов; желаемое архибосс-оружие в профиле выбирается по ней.',
    },
    iconPath: {
      ...str,
      nullable: true,
      description:
        'Иконка из импорта игрового каталога TL (решение 30), путь в apps/web/public/tl-icons; null — предмет создан офицерами вручную.',
    },
    tier: {
      ...str,
      nullable: true,
      description: 'Тир предмета из импорта (T1/T2/T3); null — предмет создан офицерами вручную.',
    },
    targetRoles: array({
      type: 'string',
      enum: ['ALL', 'DPS', 'HEALER', 'TANK'],
      description: 'Кому нужна: ALL («Все») несовместимо с конкретными ролями.',
    }),
    defaultStartPrice: {
      type: 'integer',
      nullable: true,
      description: 'Рекомендованная стартовая цена лота; null — лот стартует с 0.',
    },
    lotsCount: {
      type: 'integer',
      description: 'Сколько раз предмет выставлялся лотами; занятый предмет не удаляется.',
    },
  }),
  ItemPage: object({ entries: array(ref('Item')), total: num }),
  ItemDetail: {
    allOf: [
      ref('Item'),
      {
        type: 'object',
        properties: {
          tlStats: {
            type: 'object',
            nullable: true,
            description:
              'Игровые характеристики из импорта каталога TL (решение 30): требуемый уровень, базовые статы, спец.перк, сет. null — предмет создан офицерами вручную.',
          },
        },
      },
    ],
  },
  ItemOption: object({
    id: str,
    name: str,
    rarity: nullable(str),
    isArchboss: {
      type: 'boolean',
      description: 'Отметка «Архибосс» (#208): желаемое архибосс-оружие выбирается по ней.',
    },
    iconPath: {
      ...str,
      nullable: true,
      description:
        'Иконка из импорта игрового каталога TL (решение 30); null — предмет создан офицерами вручную.',
    },
  }),
};
const manualAmount = schemas.ManualDkp.properties?.amount as SchemaObject;
manualAmount.not = { enum: [0] };
manualAmount.example = 1;
(schemas.SubmitCheckIn.properties!.code as SchemaObject).example = '123';
for (const name of ['CreateMember', 'ChangeRank']) {
  const assignedRank = schemas[name].properties?.rank as SchemaObject;
  assignedRank.enum = ['OFFICER', 'MEMBER'];
  assignedRank.example = 'MEMBER';
}

const fieldDescriptions: Record<string, string> = {
  nickname: 'Игровой ник участника.',
  combatRole: 'Боевая роль: DPS — ДД, HEALER — хил, TANK — танк.',
  weapons: 'Оружие RU-сервера.',
  comment: 'Комментарий к действию; сохраняется в аудите.',
  dkpReward: 'Плата ДКП за ивент, фиксируется при запуске.',
  startsAt: 'Начало ивента (ISO 8601 с часовым поясом).',
  endsAt: 'Конец ивента, позже начала (ISO 8601 с часовым поясом).',
  raidLeadId: 'Идентификатор участника, назначенного РЛ.',
  eventTypeId: 'Идентификатор типа ивента из /event-types.',
  memberId: 'Идентификатор участника из /members.',
  eventId: 'Идентификатор ивента из /events.',
  weekdays: 'Дни недели в UTC: 0 — воскресенье, 6 — суббота.',
  weeks: 'Число недель серии, включая первую.',
  expectedVersion: 'Текущая версия страницы; при несовпадении возвращается 409.',
  sourceVersion: 'Версия, из которой восстановить текст новой публикацией.',
  contentMd: 'Текст страницы в Markdown.',
  limit: 'Размер страницы.',
  offset: 'Число пропускаемых записей.',
  gameTimeAnchor: 'Известный момент начала игровой дневной фазы (ISO 8601).',
  gameTimeDayMinutes: 'Длительность игрового дня в минутах.',
  gameTimeNightMinutes: 'Длительность игровой ночи в минутах.',
};
for (const schema of Object.values(schemas)) {
  for (const [name, value] of Object.entries(schema.properties ?? {})) {
    if ('$ref' in value) continue;
    schema.properties![name] = {
      ...value,
      description: value.description ?? fieldDescriptions[name],
    };
  }
}
