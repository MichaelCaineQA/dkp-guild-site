import { Injectable, Logger } from '@nestjs/common';
import { lotAwardRow, lotExpired, winningBid, type LotCloseResult } from '@dkp/shared';
import { serializable } from '../prisma/serializable';
import type { Prisma } from '@prisma/client';
import { enqueueLotResult } from '../discord-notifications/lot-result-notifications';
import { enqueueDiscordLotDm } from '../discord-notifications/discord-dm-outbox';
import { enqueueTelegramLot } from '../telegram/telegram-outbox';
import { NOOP_AUCTION_EVENTS, type AuctionEventsPort } from '../realtime/auction-events';

interface StoredBid {
  id: string;
  memberId: string;
  amount: number;
  fullCost: number;
  markupPct: number;
  discountPct: number;
}

interface StoredAuction {
  id: string;
  status: string;
  timerFromFirstBid: boolean;
  noBidTimeoutSec: number | null;
  firstBidAt: Date | null;
  endsAt: Date | null;
  /** Начало раунда после перезапуска (#386): якорь ожидания первой ставки. */
  roundStartedAt: Date | null;
  createdAt: Date;
  lootDrop: { item: { name: string } };
  bids: Array<StoredBid & { member: { nickname: string } }>;
}

/** Лёгкая проекция для прохода свипера (без ставок). */
interface StoredOpenLot {
  id: string;
  timerFromFirstBid: boolean;
  noBidTimeoutSec: number | null;
  firstBidAt: Date | null;
  endsAt: Date | null;
  roundStartedAt: Date | null;
  createdAt: Date;
}

/** Минимальный интерфейс БД — для юнит-тестов без Prisma. */
export interface CloseTx {
  auction: {
    findUnique(args: {
      where: { id: string };
      include: { lootDrop: { include: { item: true } }; bids: { include: { member: true } } };
    }): Promise<StoredAuction | null>;
    update(args: {
      where: { id: string };
      data: { status: 'CLOSED' | 'PENDING_HANDOFF' };
    }): Promise<unknown>;
  };
  lootAward: {
    create(args: {
      data: {
        auctionId: string;
        winnerId: string;
        finalPrice: number;
        markupPct: number;
        discountPct: number;
      };
    }): Promise<unknown>;
  };
  dkpEntry: {
    create(args: {
      data: {
        requestId: string;
        memberId: string;
        type: 'AUCTION_SPEND';
        amount: number;
        auctionId: string;
        comment: string;
      };
    }): Promise<unknown>;
  };
  auditLog: {
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
  };
}

export interface CloseDb extends CloseTx {
  auction: CloseTx['auction'] & {
    findMany(args: { where: { status: 'OPEN' } }): Promise<StoredOpenLot[]>;
  };
  $transaction<R>(
    work: (tx: CloseTx) => Promise<R>,
    options: { isolationLevel: 'Serializable'; timeout?: number },
  ): Promise<R>;
}

/**
 * Закрытие истёкших лотов, определение победителя и атомарное списание ДКП
 * (issue #95, план 2.4 и 6, п. 3, 7 и 9).
 *
 * Источник истины — серверное время: свипер периодически проходит по открытым
 * лотам и закрывает просроченные, поэтому перезапуск обработчика безопасен —
 * после старта просроченные лоты закрываются первым же проходом. Каждое
 * закрытие — сериализуемая транзакция с повторным чтением статуса: повторный
 * или одновременный проход не создаёт дубликаты выдачи и списания (вторая
 * защита — уникальные LootAward.auctionId и DkpEntry.requestId).
 *
 * Победитель — автор последней (максимальной) валидной ставки; списывается
 * полная стоимость с применимой наценкой из ставки, запись в журнал ДКП —
 * единственная, append-only. Баланс может уйти в минус (план 6, п. 7).
 * Лот с победителем переходит в «Ожидает выдачи» (#388, решение 28): ставки
 * прекращаются, получатель и цена зафиксированы, а факт передачи предмета
 * подтверждает отдельное действие. Лот без ставок закрывается без победителя
 * и расхода (план 6, п. 9). Аудит пишется от системы (без автора-игрока) в той
 * же транзакции.
 */
@Injectable()
export class AuctionCloseService {
  private readonly logger = new Logger(AuctionCloseService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;

  constructor(
    private readonly db: CloseDb,
    private readonly now: () => Date = () => new Date(),
    /** Период прохода свипера, мс; 0 — отключить (для тестов). */
    private readonly sweepIntervalMs = 1000,
    private readonly events: AuctionEventsPort = NOOP_AUCTION_EVENTS,
  ) {}

  onModuleInit(): void {
    if (this.sweepIntervalMs <= 0) return;
    // Сразу закрываем лоты, просроченные за время простоя (рестарт/авария).
    void this.closeDue();
    this.timer = setInterval(() => void this.closeDue(), this.sweepIntervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Проход по открытым лотам: закрывает все истёкшие. Сбой одного лота
   * не прерывает остальные и будет повторён на следующем проходе.
   * Возвращает число закрытых лотов.
   */
  async closeDue(): Promise<number> {
    if (this.sweeping) return 0; // защита от наложения проходов
    this.sweeping = true;
    try {
      const now = this.now();
      const openLots = await this.db.auction.findMany({ where: { status: 'OPEN' } });
      let closed = 0;
      for (const lot of openLots) {
        if (!lotExpired(this.toExpiryParams(lot), now)) continue;
        try {
          const result = await this.closeExpiredLot(lot.id);
          if (result.closed) closed += 1;
        } catch (error) {
          this.logger.error(`Не удалось закрыть лот ${lot.id}`, error as Error);
        }
      }
      return closed;
    } finally {
      this.sweeping = false;
    }
  }

  /**
   * Идемпотентное закрытие одного лота: статус, выдача, списание и аудит
   * фиксируются согласованно в одной сериализуемой транзакции. Повторный
   * вызов (гонка свипера, ручной повтор) видит уже не OPEN и ничего не делает.
   */
  async closeExpiredLot(auctionId: string): Promise<LotCloseResult> {
    const now = this.now();
    const result = await serializable(this.db, async (tx) => {
      const auction = await tx.auction.findUnique({
        where: { id: auctionId },
        include: { lootDrop: { include: { item: true } }, bids: { include: { member: true } } },
      });
      if (!auction || auction.status !== 'OPEN') {
        return { closed: false, skipped: true, winner: null };
      }
      if (!lotExpired(this.toExpiryParams(auction), now)) {
        return { closed: false, skipped: true, winner: null };
      }

      const itemName = auction.lootDrop.item.name;
      const top = winningBid(auction.bids);
      // С победителем — в ожидание выдачи (#388); без ставок — завершён.
      await tx.auction.update({
        where: { id: auctionId },
        data: { status: top ? 'PENDING_HANDOFF' : 'CLOSED' },
      });

      if (!top) {
        await tx.auditLog.create({
          data: {
            actorMemberId: null,
            actorIsAdmin: false,
            action: 'AUCTION_CLOSE',
            entityType: 'Auction',
            entityId: auctionId,
            comment: `Лот «${itemName}» завершён без ставок — предмет остаётся в гильдии`,
          },
        });
        await enqueueLotResult(tx as unknown as Prisma.TransactionClient, auctionId, 'close', {
          kind: 'no-winner',
          itemName,
        });
        return { closed: true, skipped: false, winner: null };
      }

      await tx.lootAward.create({
        data: {
          auctionId,
          winnerId: top.memberId,
          finalPrice: top.fullCost,
          markupPct: top.markupPct,
          discountPct: top.discountPct,
        },
      });
      await tx.dkpEntry.create({
        data: {
          requestId: `auction-close:${auctionId}`,
          memberId: top.memberId,
          type: 'AUCTION_SPEND',
          amount: -top.fullCost,
          auctionId,
          comment: `Трата на аукционе: «${itemName}» за ${top.fullCost}` + priceModifiers(top),
        },
      });
      await tx.auditLog.create({
        data: {
          actorMemberId: null,
          actorIsAdmin: false,
          action: 'AUCTION_CLOSE',
          entityType: 'Auction',
          entityId: auctionId,
          comment:
            `Торги лота «${itemName}» окончены: победитель ${top.member.nickname}, ` +
            `списано ${top.fullCost} ДКП` +
            priceModifiers(top) +
            '; предмет ожидает выдачи',
        },
      });
      await enqueueLotResult(tx as unknown as Prisma.TransactionClient, auctionId, 'close', {
        kind: 'awarded',
        itemName,
        winnerName: top.member.nickname,
        price: top.fullCost,
        correction: false,
      });
      await enqueueTelegramLot(tx as unknown as Prisma.TransactionClient, top.memberId, auctionId, {
        kind: 'WON',
        winnerRevision: 0,
      });
      await enqueueDiscordLotDm(tx as unknown as Prisma.TransactionClient, top.memberId, {
        kind: 'DM_WON',
        auctionId,
        winnerRevision: 0,
      });
      return {
        closed: true,
        skipped: false,
        winner: lotAwardRow(top.member, {
          winnerId: top.memberId,
          finalPrice: top.fullCost,
          markupPct: top.markupPct,
          discountPct: top.discountPct,
          handedOffAt: null,
          handedOffBy: null,
          handedOffByAdmin: false,
        }),
      };
    });
    // Realtime-событие — после фиксации закрытия (issue #97); повторный
    // (skipped) проход ничего не отправляет.
    if (result.closed) this.events.lotClosed(auctionId, result.winner, 'EXPIRED');
    return result;
  }

  private toExpiryParams(lot: {
    timerFromFirstBid: boolean;
    noBidTimeoutSec: number | null;
    firstBidAt: Date | null;
    endsAt: Date | null;
    roundStartedAt: Date | null;
    createdAt: Date;
  }) {
    return {
      timerKind: (lot.timerFromFirstBid ? 'FIRST_BID' : 'OPENING') as 'FIRST_BID' | 'OPENING',
      endsAt: lot.endsAt,
      firstBidAt: lot.firstBidAt,
      noBidTimeoutSec: lot.noBidTimeoutSec,
      createdAt: lot.createdAt,
      roundStartedAt: lot.roundStartedAt,
    };
  }
}

/** Наценка и скидка в комментарии журнала/аудита (пусто — чистая цена). */
function priceModifiers(bid: { markupPct: number; discountPct: number }): string {
  const parts: string[] = [];
  if (bid.markupPct > 0) parts.push(`с наценкой ${bid.markupPct}%`);
  if (bid.discountPct > 0) parts.push(`со скидкой ${bid.discountPct}%`);
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}
