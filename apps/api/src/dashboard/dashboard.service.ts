import { ForbiddenException, Injectable } from '@nestjs/common';
import {
  canViewGuildGearScore,
  isGearScoreStale,
  can,
  computeBalance,
  frozenAmount,
  getMoscowDayBounds,
  selectDashboardEvents,
  sortTeamMembers,
  winningBid,
  type DashboardData,
  type MemberWallet,
  type PermissionActor,
} from '@dkp/shared';
import type { PrismaClient } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuctionsService } from '../auctions/auctions.service';
import { toAbsenceRow, type AbsenceRow } from '../absences/absences.service';
import { gearScoreStaleDays } from '../settings/gear-score-settings';
export type DashboardDb = Pick<
  PrismaClient,
  | 'event'
  | 'member'
  | 'pack'
  | 'gearScoreRecord'
  | 'guild'
  | 'auction'
  | 'dkpEntry'
  | 'setting'
  | 'absence'
>;

/** Сколько ближайших заявок показывает виджет «Мои отсутствия». */
const ABSENCE_WIDGET_LIMIT = 3;
@Injectable()
export class DashboardService {
  constructor(
    private readonly db: DashboardDb,
    private readonly audit: AuditService,
    private readonly auctions: AuctionsService,
  ) {}
  /**
   * «Мой кошелёк» (issue #81, план 2.8 и 6 п. 5): фактический баланс журнала
   * и замороженные очки — ожидаемые списания по открытым лотам, где игрок
   * ведёт. Расчёт заморозки — общий с проверкой ставок (frozenAmount), т.е.
   * для каждого лота только ведущая ставка с уже применёнными наценкой
   * и скидкой; перебитая ставка, отменённый и завершённый лот исключаются.
   * Ставки в журнал не пишутся — списание появится в балансе при завершении.
   */
  async wallet(actor: PermissionActor): Promise<MemberWallet> {
    const memberId = actor.memberId;
    if (!memberId) throw new ForbiddenException('Кошелёк доступен участникам гильдии');
    const [lots, entries] = await Promise.all([
      this.db.auction.findMany({
        where: { status: 'OPEN' },
        orderBy: [{ endsAt: 'asc' }, { createdAt: 'asc' }],
        include: { lootDrop: { include: { item: true } }, bids: true },
      }),
      this.db.dkpEntry.findMany({
        where: { memberId },
        select: { amount: true },
      }),
    ]);
    const balance = computeBalance(entries);
    const frozen = frozenAmount(memberId, lots);
    return {
      balance,
      frozen,
      available: balance - frozen,
      lots: lots
        .map((lot) => ({ lot, top: winningBid(lot.bids) }))
        .filter((row) => row.top !== null && row.top.memberId === memberId)
        .map(({ lot, top }) => ({
          lotId: lot.id,
          itemName: lot.lootDrop.item.name,
          fullCost: top!.fullCost,
          endsAt: lot.endsAt?.toISOString() ?? null,
        })),
    };
  }

  /**
   * Виджет «Мои отсутствия» (план 2.8): до трёх ближайших активных заявок
   * игрока — идущие сейчас раньше будущих, у них и начало раньше. Отбор и
   * срез — в базе (issue #389): виджет опрашивается каждые 15 секунд и не
   * скачивает постраничный список заявок целиком. Закончившиеся — по ивенту,
   * если заявка на ивент, — и отменённые не попадают.
   */
  async absences(actor: PermissionActor, now = new Date()): Promise<AbsenceRow[]> {
    const memberId = actor.memberId;
    if (!memberId) return [];
    const rows = await this.db.absence.findMany({
      where: {
        memberId,
        status: 'ACTIVE',
        OR: [{ event: { endsAt: { gte: now } } }, { eventId: null, dateTo: { gte: now } }],
      },
      orderBy: [{ dateFrom: 'asc' }, { id: 'asc' }],
      take: ABSENCE_WIDGET_LIMIT,
      include: {
        member: { select: { nickname: true } },
        seenBy: { select: { actorKey: true } },
        event: { select: { startsAt: true, endsAt: true, name: true } },
      },
    });
    return rows.map(toAbsenceRow);
  }

  async get(actor: PermissionActor, now = new Date()): Promise<DashboardData> {
    const { start, end } = getMoscowDayBounds(now);
    const [events, team, audit, guild, myAuction] = await Promise.all([
      this.db.event.findMany({
        where: { startsAt: { gte: start, lt: end }, status: { not: 'CANCELLED' } },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          name: true,
          eventTypeId: true,
          eventType: { select: { name: true } },
          mode: true,
          status: true,
          seriesId: true,
          participation: true,
          startsAt: true,
          endsAt: true,
          dkpReward: true,
          raidLeadId: true,
          creatorId: true,
          raidLead: { select: { nickname: true } },
          place: true,
          notes: true,
          scope: true,
          kpId: true,
          packId: true,
          kp: { select: { name: true } },
          pack: { select: { name: true } },
        },
      }),
      this.team(actor, now),
      actor.memberId || can(actor, 'audit.view')
        ? this.audit.list({ limit: 10 }, actor)
        : Promise.resolve(null),
      this.db.guild.findFirst({
        orderBy: { createdAt: 'asc' },
        select: { gameTimeAnchor: true, gameTimeDayMinutes: true, gameTimeNightMinutes: true },
      }),
      // Виджет «Мой аукцион» (план 2.8): лот с ближайшим окончанием среди
      // ставок игрока; обновляется при открытии страницы, без realtime.
      this.auctions.myNearestBidLot(actor.memberId ?? null),
    ]);
    return {
      generatedAt: now.toISOString(),
      events: selectDashboardEvents(events, now).map(
        ({ eventType, raidLead, startsAt, endsAt, kp, pack, ...event }) => ({
          ...event,
          scopeName:
            event.scope === 'PACK' ? pack!.name : event.scope === 'KP' ? kp!.name : 'Вся гильдия',
          startsAt: startsAt.toISOString(),
          endsAt: endsAt.toISOString(),
          eventTypeName: eventType.name,
          raidLeadName: raidLead.nickname,
        }),
      ),
      team,
      auction: myAuction,
      audit:
        audit?.entries.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })) ?? null,
      gameTime: guild ? { ...guild, gameTimeAnchor: guild.gameTimeAnchor.toISOString() } : null,
    };
  }
  private async team(actor: PermissionActor, now: Date): Promise<DashboardData['team']> {
    if (!actor.memberId) return null;
    const self = await this.db.member.findUnique({
      where: { id: actor.memberId },
      select: { packId: true },
    });
    if (!self?.packId) return null;
    const pack = await this.db.pack.findUnique({
      where: { id: self.packId },
      select: {
        id: true,
        name: true,
        leaderId: true,
        members: {
          // Заблокированные скрыты из «Моей команды» (issue #149).
          where: { blockedAt: null },
          select: {
            id: true,
            avatar: true,
            avatarColor: true,
            nickname: true,
            rank: true,
            weapons: true,
            combatRole: true,
            createdAt: true,
            packJoinedAt: true,
          },
        },
      },
    });
    if (!pack) return null;
    // В общем виджете ни собственный профиль, ни лидерство не расширяет видимость GS.
    const privileged = canViewGuildGearScore(actor);
    const staleDays = privileged ? await gearScoreStaleDays(this.db) : 0;
    const scores = privileged
      ? await this.db.gearScoreRecord.findMany({
          where: {
            memberId: { in: pack.members.map((m) => m.id) },
            NOT: { screenshotIds: { isEmpty: true } },
          },
          distinct: ['memberId'],
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { memberId: true, value: true, createdAt: true, screenshotIds: true },
        })
      : [];
    const score = new Map(scores.map((row) => [row.memberId, row]));
    return {
      id: pack.id,
      name: pack.name,
      members: sortTeamMembers(pack.members, pack.leaderId).map((m) => ({
        id: m.id,
        avatar: m.avatar as import('@dkp/shared').Avatar | null,
        avatarColor: m.avatarColor as import('@dkp/shared').AvatarColor | null,
        nickname: m.nickname,
        rank: m.rank,
        weapons: m.weapons,
        combatRole: m.combatRole,
        leader: m.id === pack.leaderId,
        ...(privileged
          ? {
              gearScore: score.get(m.id)?.value ?? null,
              gearScoreStale: isGearScoreStale(
                score.has(m.id) ? [score.get(m.id)!] : [],
                staleDays,
                now,
              ),
            }
          : {}),
      })),
    };
  }
}
