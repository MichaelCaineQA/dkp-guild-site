import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  winningBid,
  compareFinishedLots,
  auctionsQuerySchema,
  splitWindow,
  lootLogQuerySchema,
  lotAwardRow,
  prefersArchbossItemAtLotCreation,
  prefersItemAtLotCreation,
  createStandaloneLotSchema,
  isCatalogOnlyRarity,
  lotDurationSec,
  suggestLotDefaults,
  snapshotPrefersItem,
  type AuctionListPage,
  type AuctionListRow,
  type AuctionLotRow,
  type DashboardAuction,
  type ItemTargetRole,
  type LotAwardFields,
  type LotDefaults,
  type LotStatus,
  type LootLogPage,
  type LootLogQuery,
  type LootLogRow,
  type SegmentTake,
} from '@dkp/shared';
import { NOOP_AUCTION_EVENTS, type AuctionEventsPort } from '../realtime/auction-events';
import { readAuctionSettings, type AuctionSettingsDb } from '../settings/auction-settings';
import type { EventsActor } from '../events/events.service';
import type { AuditWriter } from '../members/members.service';
import { snapshotBidderProfiles, type BidderProfilesDb } from './bidder-profiles';
import { bidderProfileAtCreation, type BidderProfiles } from '@dkp/shared';
import { serializable } from '../prisma/serializable';
import { enqueueLotCreated } from '../discord-notifications/lot-result-notifications';
import type { Prisma } from '@prisma/client';

interface StoredBid {
  id: string;
  memberId: string;
  amount: number;
  fullCost: number;
  member: { nickname: string };
}

interface StoredLot {
  targetRoles?: ItemTargetRole[];
  bidderProfiles?: BidderProfiles;
  id: string;
  status: string;
  property: string | null;
  startPrice: number;
  step: number;
  timerFromFirstBid: boolean;
  durationSec: number;
  antiSnipeSec: number;
  antiSnipeExtendSec: number;
  noBidTimeoutSec: number | null;
  markupPct: number;
  discountPct: number;
  firstBidAt: Date | null;
  endsAt: Date | null;
  createdAt: Date;
  lootDrop: {
    itemId: string;
    item: { name: string; rarity: string | null; targetRoles: ItemTargetRole[] };
  };
  bids: StoredBid[];
  award: (LotAwardFields & { winner: { nickname: string } }) | null;
}

/** Выдача лут-лога: лот → дроп → предмет и событие, получатель, цена. */
interface StoredAward {
  id: string;
  finalPrice: number;
  markupPct: number;
  discountPct: number;
  createdAt: Date;
  /** Подтверждение передачи предмета (#388): null — предмет ещё не передан. */
  handedOffAt: Date | null;
  winner: { id: string; nickname: string };
  auction: {
    id: string;
    status: string;
    lootDrop: {
      itemId: string;
      /** null — лот вне ивента, «хранилище гильдии» (#137). */
      event: { id: string; name: string; startsAt: Date } | null;
      item: { name: string; rarity: string | null };
    };
  };
}

interface StoredItem {
  id: string;
  name: string;
  rarity: string | null;
  slot: string | null;
  targetRoles: ItemTargetRole[];
  defaultStartPrice: number | null;
}

interface StoredAuction {
  id: string;
  status: string;
  property: string | null;
  startPrice: number;
  step: number;
  timerFromFirstBid: boolean;
  durationSec: number;
  antiSnipeSec: number;
  antiSnipeExtendSec: number;
  noBidTimeoutSec: number | null;
  markupPct: number;
  discountPct: number;
  firstBidAt: Date | null;
  endsAt: Date | null;
  createdAt: Date;
}

const LOT_INCLUDE = {
  lootDrop: { include: { item: true } },
  bids: { include: { member: true } },
  award: { include: { winner: true, handedOffBy: { select: { nickname: true } } } },
} as const;

/** Минимальный интерфейс БД — для юнит-тестов без Prisma. */
export interface AuctionsDb extends AuctionSettingsDb {
  $transaction<T>(
    work: (tx: AuctionsDb) => Promise<T>,
    options: { isolationLevel: 'Serializable'; timeout?: number },
  ): Promise<T>;
  item: {
    findUnique(args: { where: { id: string } }): Promise<StoredItem | null>;
  };
  lootDrop: {
    create(args: {
      data: { eventId: null; itemId: string };
    }): Promise<{ id: string; createdAt: Date }>;
  };
  auction: {
    findUnique(args: {
      where: { id: string };
      include: typeof LOT_INCLUDE;
    }): Promise<StoredLot | null>;
    /** Статус вкладки; «Завершённые» — общая для ожидающих выдачи и завершённых (#388). */
    findMany(args: {
      where: { status: string };
      orderBy: Array<{ endsAt?: 'asc' | 'desc'; createdAt?: 'asc' | 'desc'; id?: 'asc' | 'desc' }>;
      /** Страница списка (#389); без них — все лоты статуса (виджет дашборда). */
      skip?: number;
      take?: number;
      include: typeof LOT_INCLUDE;
    }): Promise<StoredLot[]>;
    /** Число лотов статуса — общее число строк вкладки. */
    count(args: { where: { status: string } }): Promise<number>;
    create(args: {
      data: {
        lootDropId: string;
        property: string | null;
        startPrice: number;
        step: number;
        durationSec: number;
        timerFromFirstBid: boolean;
        antiSnipeSec: number;
        antiSnipeExtendSec: number;
        noBidTimeoutSec: number | null;
        markupPct: number;
        discountPct: number;
        targetRoles: ItemTargetRole[];
        bidderProfiles: BidderProfiles;
        endsAt: Date | null;
      };
    }): Promise<StoredAuction>;
  };
  member: {
    findMany: BidderProfilesDb['member']['findMany'];
    findUnique(args: { where: { id: string } }): Promise<{
      id: string;
      preferredItemId: string | null;
      combatRole?: import('@dkp/shared').CombatRole | null;
      prevPreferredItemId: string | null;
      preferredItemChangedAt: Date | null;
      preferredArchbossItemId: string | null;
      prevPreferredArchbossItemId: string | null;
      preferredArchbossItemChangedAt: Date | null;
    } | null>;
  };
  lootAward: {
    findMany(args: {
      where: {
        winnerId?: string;
        auction?: { lootDrop?: { eventId?: string; itemId?: string } };
      };
      orderBy: Array<{ createdAt?: 'desc'; id?: 'desc' }>;
      take?: number;
      skip: number;
      include: {
        winner: true;
        auction: { include: { lootDrop: { include: { event: true; item: true } } } };
      };
    }): Promise<StoredAward[]>;
    count(args: { where: Record<string, unknown> }): Promise<number>;
  };
  auditLog: AuditWriter;
}

/**
 * Список лотов для экрана аукциона (issue #98, план 2.4/6 п. 10) и данные
 * виджета «Мой аукцион» (план 2.8). Ставки видны всем членам гильдии;
 * myBid — только собственные ставки просматривающего.
 */
@Injectable()
export class AuctionsService {
  constructor(
    private readonly db: AuctionsDb,
    private readonly events: AuctionEventsPort = NOOP_AUCTION_EVENTS,
  ) {}

  /**
   * Лоты одной вкладки — страницей (issue #98, план 2.4/6 п. 10; #389):
   * открытые — по ближайшему окончанию, архив — новые сверху; последний ключ
   * сортировки — id, поэтому строки не пропадают и не дублируются между
   * страницами. «Завершённые» (#388) — общая вкладка ожидающих выдачи и
   * завершённых лотов: ожидающие впереди, внутри групп — новые сверху. Порядок
   * двух групп задаётся двумя запросами к базе, окно страницы делится между
   * ними (splitWindow); ставки подгружаются только для лотов страницы.
   */
  async list(query: unknown = {}, viewerMemberId: string | null = null): Promise<AuctionListPage> {
    const { status, limit, offset } = auctionsQuerySchema.parse(query);
    const archiveOrder = [{ createdAt: 'desc' }, { id: 'desc' }] as const;
    const orderBy: Array<{
      endsAt?: 'asc' | 'desc';
      createdAt?: 'asc' | 'desc';
      id?: 'asc' | 'desc';
    }> =
      status === 'OPEN'
        ? [{ endsAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }]
        : [...archiveOrder];
    const pageOf = (lotStatus: string, window: SegmentTake) =>
      this.db.auction.findMany({
        where: { status: lotStatus },
        orderBy,
        ...window,
        include: LOT_INCLUDE,
      });
    const segment = async (lotStatus: string, window: SegmentTake | null) =>
      window ? pageOf(lotStatus, window) : [];
    // Снимок предпочтения просматривающего (решение 18): myPreferred —
    // на момент создания каждого лота, не текущий выбор.
    const viewerQuery = () =>
      viewerMemberId ? this.db.member.findUnique({ where: { id: viewerMemberId } }) : null;

    let lots: StoredLot[];
    let total: number;
    let viewer: Awaited<ReturnType<typeof viewerQuery>>;
    if (status === 'CLOSED') {
      const [pendingTotal, closedTotal] = await Promise.all([
        this.db.auction.count({ where: { status: 'PENDING_HANDOFF' } }),
        this.db.auction.count({ where: { status: 'CLOSED' } }),
      ]);
      const window = splitWindow(offset, limit, pendingTotal);
      const [pending, closed, me] = await Promise.all([
        segment('PENDING_HANDOFF', window.first),
        segment('CLOSED', window.second),
        viewerQuery(),
      ]);
      lots = [...pending, ...closed];
      total = pendingTotal + closedTotal;
      viewer = me;
    } else {
      const [rows, count, me] = await Promise.all([
        pageOf(status, { skip: offset, take: limit }),
        this.db.auction.count({ where: { status } }),
        viewerQuery(),
      ]);
      lots = rows;
      total = count;
      viewer = me;
    }
    const entries = lots.map((lot) => this.toRow(lot, viewerMemberId, viewer));
    // Правило порядка вкладки — общая функция; сегменты базы дают тот же
    // порядок, поэтому сортировка страницы ничего не двигает, но страхует
    // от выдачи, подтверждённой между подсчётом сегментов и чтением строк.
    if (status === 'CLOSED') entries.sort(compareFinishedLots);
    return { entries, total };
  }

  async get(auctionId: string, viewerMemberId: string | null): Promise<AuctionListRow> {
    const [lot, viewer] = await Promise.all([
      this.db.auction.findUnique({ where: { id: auctionId }, include: LOT_INCLUDE }),
      viewerMemberId ? this.db.member.findUnique({ where: { id: viewerMemberId } }) : null,
    ]);
    if (!lot) throw new NotFoundException('Лот не найден');
    return this.toRow(lot, viewerMemberId, viewer);
  }

  /** Начальные значения лота вне ивента (план 6, п. 1) — из настроек и предмета. */
  async defaultsForItem(itemId: string): Promise<LotDefaults> {
    const item = await this.mustGetItem(itemId);
    const settings = await readAuctionSettings(this.db);
    return suggestLotDefaults(item, settings);
  }

  /**
   * Создание лота вне ивента — «хранилище гильдии» (#137, план 2.4): дроп
   * без ивента + лот с теми же снапшотами и таймерами, что у лота по дропу
   * ивента (план 6, п. 1–3 и 6). Право auctions.create уже
   * проверены гардом на контроллере — цели-ивента здесь нет.
   */
  async createLot(body: unknown, actor: EventsActor): Promise<AuctionLotRow> {
    const lot = await serializable(this.db, (tx) =>
      new AuctionsService(tx).createLotInTransaction(body, actor),
    );
    this.events.lotCreated(lot);
    return lot;
  }

  private async createLotInTransaction(body: unknown, actor: EventsActor): Promise<AuctionLotRow> {
    const parsed = createStandaloneLotSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Некорректные параметры лота',
      );
    }
    const input = parsed.data;
    const item = await this.mustGetItem(input.itemId);
    const settings = await readAuctionSettings(this.db);
    const durationSec = lotDurationSec(input.durationValue, input.durationUnit);
    const fromFirstBid = input.timerKind === 'FIRST_BID';
    const antiSnipeExtendSec =
      input.antiSnipeExtendSec ??
      (fromFirstBid ? settings.antiSnipeExtendLiveSec : settings.antiSnipeExtendLongSec);
    const drop = await this.db.lootDrop.create({
      data: { eventId: null, itemId: item.id },
    });
    const auction = await this.db.auction.create({
      data: {
        lootDropId: drop.id,
        property: input.property || null,
        startPrice: input.startPrice,
        step: input.step,
        durationSec,
        timerFromFirstBid: fromFirstBid,
        antiSnipeSec: input.antiSnipeSec,
        antiSnipeExtendSec,
        noBidTimeoutSec: fromFirstBid ? (input.noBidTimeoutSec ?? null) : null,
        markupPct: settings.foreignClassMarkupPct,
        discountPct: settings.preferredItemDiscountPct,
        targetRoles: item.targetRoles,
        bidderProfiles: await snapshotBidderProfiles(this.db),
        endsAt: fromFirstBid ? null : new Date(Date.now() + durationSec * 1000),
      },
    });
    await this.audit(
      actor,
      'AUCTION_CREATE',
      'Auction',
      auction.id,
      `Лот «${item.name}» (хранилище гильдии): старт ${input.startPrice}, ` +
        `шаг ${input.step}, ${
          fromFirstBid
            ? `живая раздача ${durationSec} сек от первой ставки, тайм-аут без ставок ${input.noBidTimeoutSec} сек`
            : `длинный лот ${durationSec} сек от открытия`
        }, анти-снайп ${input.antiSnipeSec} сек (продление ${antiSnipeExtendSec} сек), ` +
        `наценка ${settings.foreignClassMarkupPct}%, скидка ${settings.preferredItemDiscountPct}%`,
    );
    // Анонс нового лота в Discord (#390) — в той же транзакции, что и лот.
    await enqueueLotCreated(this.db as unknown as Prisma.TransactionClient, auction.id, {
      itemId: item.id,
      itemName: item.name,
      startPrice: auction.startPrice,
      property: auction.property,
    });
    return this.toLotRow(auction);
  }

  /**
   * Виджет «Мой аукцион»: среди открытых лотов со ставкой игрока — лот
   * с ближайшим окончанием (план 2.8). null — ставок нет.
   */
  async myNearestBidLot(memberId: string | null): Promise<DashboardAuction | null> {
    if (!memberId) return null;
    const lots = await this.db.auction.findMany({
      where: { status: 'OPEN' },
      orderBy: [{ endsAt: 'asc' }, { createdAt: 'asc' }],
      include: {
        lootDrop: { include: { item: true } },
        bids: { include: { member: true } },
        award: { include: { winner: true, handedOffBy: { select: { nickname: true } } } },
      },
    });
    const mine = lots.find((lot) => lot.bids.some((bid) => bid.memberId === memberId));
    if (!mine) return null;
    const top = winningBid(mine.bids);
    return {
      lotId: mine.id,
      itemName: mine.lootDrop.item.name,
      rarity: mine.lootDrop.item.rarity,
      status: 'OPEN',
      endsAt: mine.endsAt?.toISOString() ?? null,
      topBid: top ? { amount: top.amount, memberName: top.member.nickname } : null,
    };
  }

  /**
   * Лут-лог (issue #99, план 2.4/2.9): публичная история фактических выдач —
   * LootAward, поэтому отменённые лоты и лоты без выдачи не представлены
   * как полученный лут. Фильтры (игрок/ивент/предмет) соединяются через И;
   * finalPrice — фактическое списание из append-only журнала (смена победителя
   * обновляет выдачу и дописывает записи журнала, а не переписывает их).
   * Статус лота и время подтверждённой передачи (#388) отличают выданный
   * предмет от ожидающего выдачи; у выдач до отметки время неизвестно.
   */
  async lootLog(query: unknown): Promise<LootLogPage> {
    const filters: LootLogQuery = lootLogQuerySchema.parse(query);
    const where = this.lootLogWhere(filters);
    const [rows, total] = await Promise.all([
      this.db.lootAward.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: filters.limit,
        skip: filters.offset,
        include: {
          winner: true,
          auction: { include: { lootDrop: { include: { event: true, item: true } } } },
        },
      }),
      this.db.lootAward.count({ where }),
    ]);
    return { entries: rows.map((row) => this.toLootRow(row)), total };
  }

  private lootLogWhere(filters: LootLogQuery) {
    const where: {
      winnerId?: string;
      auction?: { lootDrop?: { eventId?: string; itemId?: string } };
    } = {};
    if (filters.memberId) where.winnerId = filters.memberId;
    if (filters.eventId || filters.itemId) {
      where.auction = {
        lootDrop: {
          ...(filters.eventId ? { eventId: filters.eventId } : {}),
          ...(filters.itemId ? { itemId: filters.itemId } : {}),
        },
      };
    }
    return where;
  }

  private toLootRow(row: StoredAward): LootLogRow {
    const drop = row.auction.lootDrop;
    return {
      awardId: row.id,
      lotId: row.auction.id,
      itemId: drop.itemId,
      itemName: drop.item.name,
      rarity: drop.item.rarity,
      winnerId: row.winner.id,
      winnerName: row.winner.nickname,
      finalPrice: row.finalPrice,
      markupPct: row.markupPct,
      discountPct: row.discountPct,
      eventId: drop.event?.id ?? null,
      eventName: drop.event?.name ?? null,
      eventStartsAt: drop.event?.startsAt.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      lotStatus: row.auction.status as LotStatus,
      handedOffAt: row.handedOffAt?.toISOString() ?? null,
    };
  }

  private toLotRow(auction: StoredAuction): AuctionLotRow {
    return {
      id: auction.id,
      status: auction.status as LotStatus,
      property: auction.property,
      startPrice: auction.startPrice,
      step: auction.step,
      timerKind: auction.timerFromFirstBid ? 'FIRST_BID' : 'OPENING',
      durationSec: auction.durationSec,
      antiSnipeSec: auction.antiSnipeSec,
      antiSnipeExtendSec: auction.antiSnipeExtendSec,
      noBidTimeoutSec: auction.noBidTimeoutSec,
      markupPct: auction.markupPct,
      discountPct: auction.discountPct,
      firstBidAt: auction.firstBidAt?.toISOString() ?? null,
      endsAt: auction.endsAt?.toISOString() ?? null,
      createdAt: auction.createdAt.toISOString(),
    };
  }

  private async mustGetItem(itemId: string): Promise<StoredItem> {
    const item = await this.db.item.findUnique({ where: { id: itemId } });
    if (!item) throw new NotFoundException('Предмет не найден');
    if (isCatalogOnlyRarity(item.rarity)) {
      throw new BadRequestException('Предмет этой редкости нельзя выставить на аукцион');
    }
    return item;
  }

  private async audit(
    actor: EventsActor,
    action: string,
    entityType: string,
    entityId: string,
    comment: string,
  ): Promise<void> {
    await this.db.auditLog.create({
      data: {
        actorMemberId: actor.memberId,
        actorIsAdmin: actor.isAdmin,
        action,
        entityType,
        entityId,
        comment,
      },
    });
  }

  private toRow(
    lot: StoredLot,
    viewerMemberId: string | null,
    viewer: Awaited<ReturnType<AuctionsDb['member']['findUnique']>>,
  ): AuctionListRow {
    const top = winningBid(lot.bids);
    const viewerSnapshot =
      lot.bidderProfiles && viewer ? bidderProfileAtCreation(lot.bidderProfiles, viewer.id) : null;
    const mine = viewerMemberId
      ? (lot.bids
          .filter((bid) => bid.memberId === viewerMemberId)
          .sort((a, b) => a.amount - b.amount)
          .pop() ?? null)
      : null;
    return {
      id: lot.id,
      status: lot.status as AuctionListRow['status'],
      itemId: lot.lootDrop.itemId,
      itemName: lot.lootDrop.item.name,
      property: lot.property,
      rarity: lot.lootDrop.item.rarity,
      targetRoles: lot.targetRoles ?? lot.lootDrop.item.targetRoles,
      startPrice: lot.startPrice,
      step: lot.step,
      markupPct: lot.markupPct,
      discountPct: lot.discountPct,
      myCombatRole: viewerSnapshot ? viewerSnapshot.combatRole : (viewer?.combatRole ?? null),
      // Бейдж «ваш предмет» — по обычному пожеланию или архибосс-оружию (#208)
      myPreferred: viewerSnapshot
        ? snapshotPrefersItem(viewerSnapshot, lot.lootDrop.itemId)
        : viewer
          ? prefersItemAtLotCreation(viewer, lot.createdAt, lot.lootDrop.itemId) ||
            prefersArchbossItemAtLotCreation(viewer, lot.createdAt, lot.lootDrop.itemId)
          : false,
      timerKind: lot.timerFromFirstBid ? 'FIRST_BID' : 'OPENING',
      antiSnipeSec: lot.antiSnipeSec,
      antiSnipeExtendSec: lot.antiSnipeExtendSec,
      noBidTimeoutSec: lot.noBidTimeoutSec,
      firstBidAt: lot.firstBidAt?.toISOString() ?? null,
      endsAt: lot.endsAt?.toISOString() ?? null,
      createdAt: lot.createdAt.toISOString(),
      topBid: top
        ? {
            memberId: top.memberId,
            memberName: top.member.nickname,
            amount: top.amount,
            fullCost: top.fullCost,
          }
        : null,
      myBid: mine ? { amount: mine.amount, leading: top?.id === mine.id } : null,
      winner: lot.award ? lotAwardRow(lot.award.winner, lot.award) : null,
    };
  }
}
