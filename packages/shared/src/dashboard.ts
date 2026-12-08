import type { LotStatus } from './auction';
import type { AuditRow } from './audit';
import type { CombatRole, EventMode, EventParticipation, Rank } from './domain';
import type { Weapon } from './weapons';
/** Календарный день виджета общий для гильдии: Москва, без зависимости от TZ процесса. */
export function getMoscowDayBounds(now: Date) {
  const shifted = new Date(now.getTime() + 3 * 60 * 60_000);
  const start = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) -
      3 * 60 * 60_000,
  );
  return { start, end: new Date(start.getTime() + 24 * 60 * 60_000) };
}
/**
 * Событие уже прошло: по времени окончания либо завершено или отменено.
 * Ивент «Подведение итогов» (#399, решение 29) прошедшим не считается, пока
 * управляющий не подведёт итоги, — в списках он остаётся заметным.
 */
export function isPastEvent<T extends { endsAt: Date | string; status?: string }>(
  event: T,
  now: Date,
): boolean {
  if (event.status === 'FINALIZING') return false;
  return (
    +new Date(event.endsAt) <= +now || event.status === 'FINISHED' || event.status === 'CANCELLED'
  );
}
/** Текущие и ближайшие будущие, остаток мест — последние прошедшие; старые уходят. */
export function selectDashboardEvents<
  T extends { startsAt: Date | string; endsAt: Date | string; status?: string },
>(events: T[], now: Date): T[] {
  const { start, end } = getMoscowDayBounds(now);
  const today = events
    .filter((e) => +new Date(e.startsAt) >= +start && +new Date(e.startsAt) < +end)
    .sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt));
  const ended = (e: T) => isPastEvent(e, now);
  const upcoming = today.filter((e) => !ended(e)).slice(0, 5);
  const slots = 5 - upcoming.length;
  const recent = slots > 0 ? today.filter(ended).slice(-slots) : [];
  return [...recent, ...upcoming].sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt));
}
export function sortTeamMembers<
  T extends { id: string; createdAt: Date | string; packJoinedAt: Date | string | null },
>(members: T[], leaderId: string | null): T[] {
  return [...members].sort(
    (a, b) =>
      Number(b.id === leaderId) - Number(a.id === leaderId) ||
      +new Date(a.packJoinedAt ?? a.createdAt) - +new Date(b.packJoinedAt ?? b.createdAt) ||
      a.id.localeCompare(b.id),
  );
}
export interface DashboardEvent {
  scope: 'GUILD' | 'KP' | 'PACK';
  kpId: string | null;
  packId: string | null;
  scopeName: string;
  id: string;
  name: string;
  eventTypeId: string;
  eventTypeName: string;
  mode: EventMode;
  /** Режим участия (#351): MANDATORY — обязательный, VOLUNTARY — добровольный. */
  participation: EventParticipation;
  status: string;
  seriesId?: string | null;
  startsAt: string;
  endsAt: string;
  dkpReward: number;
  raidLeadId: string;
  creatorId?: string | null;
  raidLeadName: string;
  place: string | null;
  notes: string | null;
}
export interface DashboardTeamMember {
  avatar?: import('./profile').Avatar | null;
  avatarColor?: import('./profile').AvatarColor | null;
  id: string;
  nickname: string;
  rank: Rank;
  combatRole: CombatRole | null;
  weapons: Weapon[];
  leader: boolean;
  gearScore?: number | null;
  gearScoreStale?: boolean;
}

/** Виджет «Мой аукцион» (план 2.8, экран #98): предмет из лота с ближайшим
 * окончанием среди ставок игрока; обновляется при открытии страницы. */
export interface DashboardAuction {
  lotId: string;
  itemName: string;
  rarity: string | null;
  status: LotStatus;
  endsAt: string | null;
  topBid: { amount: number; memberName: string } | null;
}

export interface DashboardData {
  generatedAt: string;
  events: DashboardEvent[];
  team: { id: string; name: string; members: DashboardTeamMember[] } | null;
  /** Виджет «Мой аукцион»: лот с ближайшим окончанием среди ставок игрока (2.8). */
  auction: DashboardAuction | null;
  audit: AuditRow[] | null;
  gameTime: {
    gameTimeAnchor: string;
    gameTimeDayMinutes: number;
    gameTimeNightMinutes: number;
  } | null;
}
