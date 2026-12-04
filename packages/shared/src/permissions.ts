import { RANKS, type EventParticipation, type Rank } from './domain';

/**
 * Матрица прав из docs/PLAN.md, раздел 2.6. Рангов четыре: Глава, Админ,
 * Офицер, Рядовой. «Рейд-лид» — не ранг, а поле ивента: назначенный РЛ
 * получает права ведения конкретного ивента независимо от ранга.
 *
 * Права здесь — декларация для людей и тестов; эндпоинты API вешают их
 * через @RequirePermission (apps/api). «РЛ ивента» разрешается проверкой
 * target.raidLeadId в сервисах ивентов.
 */
export const PERMISSIONS = [
  'members.manage', // создание/редактирование членов — Глава/Админ
  'members.change_rank', // смена рангов — только Глава/Админ
  'members.view_roster', // состав гильдии — всем членам
  'org.create_kp',
  'org.create_pack',
  'org.edit_kp',
  'org.move_member',
  'link_requests.review', // подтверждение заявок на привязку Discord
  'settings.manage', // настройка системы, справочники
  'rules.edit', // страницы правил
  'events.manage', // создание/редактирование ивентов, назначение РЛ
  'events.conduct', // коды, чек-лист, лоты, итоги
  'attendance.manual', // ручные отметки посещения
  'absence.see', // отметка «Увидел» на отсутствиях
  'dkp.penalty', // штрафы и корректировки ДКП
  'dkp.grant', // ручное начисление ДКП вне ивента — Глава/Админ (решение 22)
  'items.manage', // справочник предметов
  'auction.bid', // ставки на аукционе
  'auctions.create', // лот вне ивента («хранилище гильдии») — Глава/Админ
  'auctions.confirm_handoff', // подтверждение фактической передачи предмета лота — Глава/Админ/Офицер (#388)
  'profile.view', // профили и статистика
  'profile.edit_own', // свой профиль: роль, прайм-тайм, GS-скрины
  'audit.view', // полный журнал действий — офицерам и выше
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Минимальный ранг для права (Глава и Админ равны по матрице 2.6). */
const MIN_RANK: Record<Permission, Rank> = {
  'members.manage': 'GUILD_LEADER',
  'members.change_rank': 'GUILD_LEADER',
  'members.view_roster': 'MEMBER',
  'org.create_kp': 'OFFICER',
  'org.create_pack': 'OFFICER',
  'org.edit_kp': 'GUILD_LEADER',
  'org.move_member': 'OFFICER',
  'link_requests.review': 'GUILD_LEADER',
  'settings.manage': 'GUILD_LEADER',
  'rules.edit': 'GUILD_LEADER',
  'events.manage': 'OFFICER',
  'events.conduct': 'OFFICER',
  'attendance.manual': 'OFFICER',
  'absence.see': 'GUILD_LEADER', // «Увидел»: Глава/Админ; лидеры КП/пачки — этап 3 (issue #38)
  'dkp.penalty': 'OFFICER',
  'dkp.grant': 'GUILD_LEADER',
  'items.manage': 'OFFICER',
  'auction.bid': 'MEMBER',
  'auctions.create': 'GUILD_LEADER',
  'auctions.confirm_handoff': 'OFFICER',
  'profile.view': 'MEMBER',
  'profile.edit_own': 'MEMBER',
  'audit.view': 'OFFICER',
};

/** Иерархия рангов: у кого больше — тот может больше. */
export const RANK_ORDER: Record<Rank, number> = {
  GUILD_LEADER: 3,
  ADMIN: 3,
  OFFICER: 2,
  MEMBER: 1,
};

/** Кто действует: резервный админ (без Member) действует как высший ранг. */
export interface PermissionActor {
  rank: Rank | null;
  /** true — резервный вход администратора (admin: без Member). */
  isAdmin?: boolean;
  /** id Member актора — для прав «РЛ ивента». */
  memberId?: string | null;
}

/** Действия, которые РЛ ивента может независимо от ранга (матрица 2.6). */
export const RAID_LEAD_ACTIONS: ReadonlySet<Permission> = new Set([
  'events.conduct',
  'attendance.manual',
  'dkp.penalty',
  // absence.see исключён (решение владельца): «Увидел» — Глава/Админ
  // (+ лидеры КП/пачки человека с этапа 3, issue #38)
]);

/** Цель действия: ивент (или другое) с назначенным РЛ, если применимо. */
export interface PermissionTarget {
  raidLeadId?: string;
  creatorId?: string | null;
  /** Режим участия ивента (#351): у добровольного организатор — создатель. */
  participation?: EventParticipation;
}

export function rankAtLeast(rank: Rank, min: Rank): boolean {
  return RANK_ORDER[rank] >= RANK_ORDER[min];
}

/**
 * Главная проверка прав: can(actor, 'events.conduct', event) — true, если
 * ранг актора достаточен ИЛИ актор — РЛ этого ивента (права «РЛ ивента»
 * из плана 2.6 работают только на назначенных ивентах).
 */
export function can(
  actor: PermissionActor,
  action: Permission,
  target?: PermissionTarget,
): boolean {
  if (actor.isAdmin) return true;
  if (actor.rank === null) return false;
  // Права «РЛ ивента» действуют на ивентах, где актор назначен рейд-лидом.
  if (
    target?.raidLeadId !== undefined &&
    !!actor.memberId &&
    target.raidLeadId === actor.memberId &&
    RAID_LEAD_ACTIONS.has(action)
  ) {
    return true;
  }

  return rankAtLeast(actor.rank, MIN_RANK[action]);
}

/** Список прав актора — для UI (подсветка доступных действий). */
export function permissionsOf(actor: PermissionActor): Permission[] {
  return PERMISSIONS.filter((permission) => can(actor, permission));
}

/** Самостоятельное редактирование профиля требует своего Member. */
export function canEditOwnProfile(actor: PermissionActor, memberId: string): boolean {
  return actor.memberId === memberId && can(actor, 'profile.edit_own');
}

/**
 * Организатор добровольного ивента (issue #351, план 2.1): им становится
 * создатель, он управляет своим ивентом независимо от ранга — как РЛ своего
 * ивента, но право привязано к creatorId и не теряется при смене РЛ.
 * На обязательные ивенты организаторское право не распространяется.
 */
export function isVoluntaryOrganizer(actor: PermissionActor, target: PermissionTarget): boolean {
  return (
    target.participation === 'VOLUNTARY' && !!actor.memberId && target.creatorId === actor.memberId
  );
}

/**
 * Право на создание ивента (issue #351): обязательные — по-прежнему
 * Глава/Админ/Офицер (events.manage); добровольный может открыть любой
 * активный участник гильдии или резервный админ, который назначает РЛ.
 */
export function canCreateEvent(actor: PermissionActor, participation: EventParticipation): boolean {
  if (participation === 'VOLUNTARY') return !!actor.memberId || !!actor.isAdmin;
  return can(actor, 'events.manage');
}

/** Управление существующим ивентом не даёт РЛ права создавать новые. */
export function canManageEvent(actor: PermissionActor, event: PermissionTarget): boolean {
  return (
    can(actor, 'events.manage') ||
    isVoluntaryOrganizer(actor, event) ||
    can(actor, 'events.conduct', event)
  );
}

/**
 * Отменить лот, начать его заново, досрочно завершить и назначить победителя
 * вручную — только Глава/Админ (план 2.4 и 6, п. 8; отмена и перезапуск —
 * #386): продлить лот может ещё управляющий ивента, но останавливать и
 * переигрывать торги решают Глава и Админ. Резервный админ (без Member) —
 * тоже может.
 */
export function canDecideLotOutcome(actor: PermissionActor): boolean {
  if (actor.isAdmin) return true;
  return actor.rank !== null && rankAtLeast(actor.rank, 'GUILD_LEADER');
}

/** Параметры завершённых/отменённых ивентов доступны только для чтения. */
export function isEventEditable(status: string): boolean {
  return status === 'PLANNED' || status === 'RUNNING';
}

export type { Rank };
export { RANKS };
