import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  assignWinnerSchema,
  can,
  cancelLotSchema,
  canDecideLotOutcome,
  checkLotExtendAllowed,
  checkLotHandoffAllowed,
  checkLotRestartAllowed,
  closeLotEarlySchema,
  confirmLotHandoffSchema,
  extendedEndsAt,
  extendLotSchema,
  isLotHandoffConfirmed,
  lotAwardRow,
  restartLotSchema,
  restartedLotTimers,
  winningBid,
  type AuctionLotRow,
  type ItemTargetRole,
  type LotHandoffResult,
  type LotHandoffRejection,
  type LotManageResult,
  type LotTimerKind,
  type LotStatus,
} from '@dkp/shared';
import { serializable } from '../prisma/serializable';
import type { Prisma } from '@prisma/client';
import {
  cancelDiscordWinnerDm,
  enqueueDiscordLotDm,
} from '../discord-notifications/discord-dm-outbox';
import {
  enqueueLotHandoff,
  enqueueLotResult,
} from '../discord-notifications/lot-result-notifications';
import { NOOP_AUCTION_EVENTS, type AuctionEventsPort } from '../realtime/auction-events';
import { enqueueTelegramLot } from '../telegram/telegram-outbox';

interface StoredBid {
  id: string;
  memberId: string;
  amount: number;
  fullCost: number;
  markupPct: number;
  discountPct: number;
  createdAt: Date;
  member: { nickname: string };
}

interface StoredAward {
  winnerId: string;
  winnerRevision?: number;
  finalPrice: number;
  markupPct: number;
  discountPct: number;
  /** Подтверждение передачи предмета (#388): пусто, пока предмет не выдан. */
  handedOffAt: Date | null;
  handedOffBy: { nickname: string } | null;
  handedOffByAdmin: boolean;
  winner: { nickname: string };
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
  targetRoles: ItemTargetRole[];
  firstBidAt: Date | null;
  endsAt: Date | null;
  /** Начало текущего раунда после «Начать заново» (#386); null — раунд первый. */
  roundStartedAt: Date | null;
  createdAt: Date;
  lootDrop: { id: string; eventId: string | null; item: { name: string } };
  bids: StoredBid[];
  award: StoredAward | null;
}

/** Минимальный интерфейс БД — для юнит-тестов без Prisma. */
export interface ManageTx {
  /** Блокировка строки лота (SELECT … FOR UPDATE) — до чтения и проверок. */
  $queryRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  auction: {
    findUnique(args: {
      where: { id: string };
      include: {
        lootDrop: { include: { item: true } };
        bids: { include: { member: true } };
        award: { include: { winner: true; handedOffBy: { select: { nickname: true } } } };
      };
    }): Promise<StoredAuction | null>;
    update(args: {
      where: { id: string };
      data: {
        status?: 'PENDING_HANDOFF' | 'CLOSED' | 'CANCELLED';
        /** Сброс таймеров перезапуска (#386): у живой раздачи endsAt пуст до первой ставки. */
        endsAt?: Date | null;
        firstBidAt?: Date | null;
        roundStartedAt?: Date | null;
      };
    }): Promise<StoredAuction>;
  };
  bid: {
    /** Ставки прежнего раунда снимаются перезапуском (#386). */
    deleteMany(args: { where: { auctionId: string } }): Promise<unknown>;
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
    update(args: {
      where: { auctionId: string };
      data: {
        winnerId?: string;
        winnerRevision?: number;
        finalPrice?: number;
        markupPct?: number;
        discountPct?: number;
        /** Подтверждение передачи предмета (#388): время, автор и признак резервного админа. */
        handedOffAt?: Date | null;
        handedOffById?: string | null;
        handedOffByAdmin?: boolean;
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
  member: {
    findUnique(args: { where: { id: string } }): Promise<{ id: string; nickname: string } | null>;
  };
  event: {
    findUnique(args: { where: { id: string } }): Promise<{
      id: string;
      status: string;
      raidLeadId: string;
      creatorId?: string | null;
    } | null>;
  };
  auditLog: {
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
  };
}

export interface ManageDb extends ManageTx {
  $transaction<R>(
    work: (tx: ManageTx) => Promise<R>,
    options: { isolationLevel: 'Serializable'; timeout?: number },
  ): Promise<R>;
}

/** Актор ручного действия: ранг нужен для прав events.conduct (план 2.6). */
export interface ManageActor {
  memberId: string | null;
  isAdmin: boolean;
  rank: string | null;
}

/**
 * Ручное управление лотом и аудит (issue #96, #386 и #388, план 2.4/2.6/2.9/6,
 * п. 8–10).
 *
 * Продлить лот могут управляющие ивента (events.conduct по ивенту лота —
 * Глава/Админ, любой Офицер, назначенный РЛ); лоты продолжают торги независимо
 * от статуса ивента (план 2.4), поэтому статус ивента их не ограничивает.
 * Отменить лот и начать его заново может только Глава/Админ (#386) — как и
 * досрочно завершить лот и назначить победителя вручную (план 6, п. 8):
 * получатель — любой игрок, цена произвольная (включая 0), без наценки;
 * списание сразу и может увести баланс в минус. При смене победителя
 * завершённого лота прежнему возвращается уплаченная сумма новой записью
 * журнала, получение передаётся новому.
 *
 * Лот с определённым победителем — при досрочном завершении или назначении —
 * переходит в «Ожидает выдачи» (#388, решение 28): ставки прекращаются,
 * получатель и цена зафиксированы, ДКП списано один раз. Факт передачи предмета
 * подтверждает Глава, Админ или Офицер (`confirmHandoff`); смена получателя
 * возвращает лот в ожидание выдачи нового получателя, даже если прежнему
 * предмет уже передан.
 *
 * Каждое действие — сериализуемая транзакция с повтором при гонке (ставка
 * или закрытие свипером успеют раньше — статус перечитывается и действие
 * корректно отклоняется); отказ не оставляет ни записей, ни аудита. Причина
 * обязательна и попадает в аудит вместе с автором, объектом и временем.
 * Отменённый лот не меняется (план 6, п. 10).
 */
@Injectable()
export class AuctionManageService {
  constructor(
    private readonly db: ManageDb,
    private readonly now: () => Date = () => new Date(),
    private readonly events: AuctionEventsPort = NOOP_AUCTION_EVENTS,
  ) {}

  /** Продление действующего лота (план 6, п. 8). */
  async extend(auctionId: string, body: unknown, actor: ManageActor): Promise<LotManageResult> {
    const parsed = extendLotSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Некорректное продление лота',
      );
    }
    const now = this.now();
    const result = await serializable(this.db, async (tx) => {
      const auction = await this.mustLoadLot(tx, auctionId);
      await this.assertCanConduct(tx, auction, actor, 'Продлить лот');
      const rejection = checkLotExtendAllowed(
        { status: auction.status as LotStatus, endsAt: auction.endsAt },
        now,
      );
      if (rejection === 'LOT_NOT_OPEN') throw new ConflictException('Лот уже не действует');
      if (rejection === 'TIMER_NOT_STARTED')
        throw new ConflictException(
          'Таймер торгов ещё не запущен: продление доступно после первой ставки',
        );
      if (rejection === 'LOT_ENDING')
        throw new ConflictException('Время торгов истекло — лот закрывается');

      const endsAt = extendedEndsAt(auction.endsAt!, parsed.data.extendSec);
      const updated = await tx.auction.update({ where: { id: auctionId }, data: { endsAt } });
      await this.audit(
        tx,
        actor,
        'AUCTION_EXTEND',
        auctionId,
        `Лот «${auction.lootDrop.item.name}» продлён на ${parsed.data.extendSec} сек`,
        parsed.data.comment,
      );
      return this.result(updated, null, null, false);
    });
    // Новое окончание — подписчикам лота после фиксации (issue #97).
    this.events.lotUpdated(auctionId, result.lot, null);
    return result;
  }

  /**
   * Отмена действующего лота (план 6, п. 8) — только Глава/Админ (#386):
   * заморозки снимаются вместе с выходом лота из открытых, списаний нет.
   */
  async cancel(auctionId: string, body: unknown, actor: ManageActor): Promise<LotManageResult> {
    const parsed = cancelLotSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Укажите причину отмены');
    }
    const result = await serializable(this.db, async (tx) => {
      await this.lockLot(tx, auctionId);
      const auction = await this.mustLoadLot(tx, auctionId);
      this.assertCanDecide(actor, 'Отменить лот');
      if (auction.status !== 'OPEN')
        throw new ConflictException('Отменить можно только действующий лот');

      const updated = await tx.auction.update({
        where: { id: auctionId },
        data: { status: 'CANCELLED' },
      });
      await this.audit(
        tx,
        actor,
        'AUCTION_CANCEL',
        auctionId,
        `Лот «${auction.lootDrop.item.name}» отменён`,
        parsed.data.comment,
      );
      await enqueueLotResult(tx as unknown as Prisma.TransactionClient, auctionId, 'cancel', {
        kind: 'cancelled',
        itemName: auction.lootDrop.item.name,
      });
      return this.result(updated, null, null, false);
    });
    // Отмена — событие закрытия после фиксации (issue #97).
    this.events.lotClosed(auctionId, null, 'CANCELLED');
    return result;
  }

  /**
   * «Начать заново» действующий лот (issue #386, план 6, п. 3 и 8) — только
   * Глава/Админ: торги переигрываются тем же лотом, предметом, связью
   * с ивентом и зафиксированными условиями. Ставки прежнего раунда снимаются,
   * и заморозка уходит вместе с ними (как при блокировке участника, #149) —
   * следующая ставка принимается от стартовой цены. Длинный лот отсчитывает
   * исходную длительность от перезапуска, живая раздача снова ждёт первую
   * ставку; продления и анти-снайп прежнего раунда сбрасываются. Дата
   * создания не меняется, поэтому ожидание первой ставки считается от начала
   * нового раунда (roundStartedAt). Победителя и списаний нет.
   */
  async restart(auctionId: string, body: unknown, actor: ManageActor): Promise<LotManageResult> {
    const parsed = restartLotSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Укажите причину перезапуска',
      );
    }
    const result = await serializable(this.db, async (tx) => {
      await this.lockLot(tx, auctionId);
      // Время — после ожидания конкурента: окончание длинного лота не должно
      // отставать на время блокировки.
      const now = this.now();
      const auction = await this.mustLoadLot(tx, auctionId);
      this.assertCanDecide(actor, 'Начать лот заново');
      const timerKind: LotTimerKind = auction.timerFromFirstBid ? 'FIRST_BID' : 'OPENING';
      const rejection = checkLotRestartAllowed(
        {
          status: auction.status as LotStatus,
          timerKind,
          endsAt: auction.endsAt,
          firstBidAt: auction.firstBidAt,
          noBidTimeoutSec: auction.noBidTimeoutSec,
          createdAt: auction.createdAt,
          roundStartedAt: auction.roundStartedAt,
        },
        now,
      );
      if (rejection === 'LOT_NOT_OPEN')
        throw new ConflictException('Начать заново можно только действующий лот');
      if (rejection === 'LOT_ENDING')
        throw new ConflictException('Время торгов истекло — лот закрывается');

      const itemName = auction.lootDrop.item.name;
      const top = winningBid(auction.bids);
      if (auction.bids.length > 0) {
        await tx.bid.deleteMany({ where: { auctionId } });
      }
      const timers = restartedLotTimers({ timerKind, durationSec: auction.durationSec }, now);
      const updated = await tx.auction.update({
        where: { id: auctionId },
        data: {
          firstBidAt: timers.firstBidAt,
          endsAt: timers.endsAt,
          roundStartedAt: timers.roundStartedAt,
        },
      });
      // Аудит хранит сводку снятого раунда: сами ставки после перезапуска не сохраняются.
      const round = top
        ? `снято ставок ${auction.bids.length}, ведущая — ${top.member.nickname} (${top.amount} ДКП)`
        : 'ставок в прежнем раунде не было';
      const clock =
        timerKind === 'FIRST_BID'
          ? 'таймер торгов стартует с первой ставки'
          : `длинный лот ${auction.durationSec} сек от перезапуска`;
      await this.audit(
        tx,
        actor,
        'AUCTION_RESTART',
        auctionId,
        `Лот «${itemName}» начат заново: ${round}; ${clock}`,
        parsed.data.comment,
      );
      return this.result(updated, null, null, false);
    });
    // Перезапуск — после фиксации (issue #97): комнате уходит свежий срез
    // с новыми таймерами и пустой историей ставок.
    this.events.lotRestarted(auctionId);
    return result;
  }

  /**
   * Досрочное завершение лота Главой/Админом (план 6, п. 8): победитель —
   * автор ведущей ставки, списание как при обычном закрытии (свипер #95
   * увидит не OPEN и повторит ничего). С победителем лот ждёт выдачи
   * предмета (#388), без ставок — завершён.
   */
  async closeEarly(auctionId: string, body: unknown, actor: ManageActor): Promise<LotManageResult> {
    const parsed = closeLotEarlySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Укажите причину досрочного завершения',
      );
    }
    const result = await serializable(this.db, async (tx) => {
      const auction = await this.mustLoadLot(tx, auctionId);
      this.assertCanDecide(actor, 'Завершить лот досрочно');
      if (auction.status !== 'OPEN')
        throw new ConflictException('Завершить досрочно можно только действующий лот');

      const itemName = auction.lootDrop.item.name;
      const top = winningBid(auction.bids);
      // С победителем — в ожидание выдачи (#388); без ставок — завершён.
      await tx.auction.update({
        where: { id: auctionId },
        data: { status: top ? 'PENDING_HANDOFF' : 'CLOSED' },
      });

      if (!top) {
        await this.audit(
          tx,
          actor,
          'AUCTION_CLOSE_EARLY',
          auctionId,
          `Лот «${itemName}» завершён досрочно без ставок — предмет остаётся в гильдии`,
          parsed.data.comment,
        );
        await enqueueLotResult(tx as unknown as Prisma.TransactionClient, auctionId, 'close', {
          kind: 'no-winner',
          itemName,
          earlyCloseReason: parsed.data.comment,
        });
        return this.result({ ...auction, status: 'CLOSED' }, null, null, false);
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
      await this.spendEntry(
        tx,
        `auction-close:${auctionId}`,
        top.memberId,
        -top.fullCost,
        auctionId,
        `Трата на аукционе: «${itemName}» за ${top.fullCost}` + priceModifiers(top),
      );
      await this.audit(
        tx,
        actor,
        'AUCTION_CLOSE_EARLY',
        auctionId,
        `Торги лота «${itemName}» окончены досрочно: победитель ${top.member.nickname}, ` +
          `списано ${top.fullCost} ДКП; предмет ожидает выдачи`,
        parsed.data.comment,
      );
      await enqueueLotResult(tx as unknown as Prisma.TransactionClient, auctionId, 'close', {
        kind: 'awarded',
        itemName,
        winnerName: top.member.nickname,
        price: top.fullCost,
        correction: false,
        earlyCloseReason: parsed.data.comment,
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
      return this.result(
        { ...auction, status: 'PENDING_HANDOFF' },
        lotAwardRow(top.member, {
          winnerId: top.memberId,
          finalPrice: top.fullCost,
          markupPct: top.markupPct,
          discountPct: top.discountPct,
          handedOffAt: null,
          handedOffBy: null,
          handedOffByAdmin: false,
        }),
        null,
        false,
      );
    });
    // Досрочное завершение — событие закрытия после фиксации (issue #97).
    this.events.lotClosed(auctionId, result.winner, 'EARLY');
    return result;
  }

  /**
   * Ручной победитель — Глава/Админ (план 6, п. 8 и 10).
   * Действующий лот закрывается назначением; у завершённого победитель
   * меняется: прежнему возвращается уплаченная сумма новой записью журнала,
   * получение передаётся новому победителю. Цена — любая, включая 0, без
   * наценки; списание сразу, без проверки баланса (может уйти в минус).
   * Повтор запроса с тем же requestId — уже применённое назначение
   * возвращается без новых записей (requestId у финансовых записей).
   *
   * С победителем лот ждёт выдачи предмета (#388). Отметка о передаче
   * принадлежит получателю: новый получатель ждёт своего подтверждения даже
   * тогда, когда прежнему предмет уже передан, а смена только цены у того же
   * получателя отметку не трогает.
   */
  async assignWinner(
    auctionId: string,
    body: unknown,
    actor: ManageActor,
  ): Promise<LotManageResult> {
    const parsed = assignWinnerSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Некорректное назначение победителя',
      );
    }
    const input = parsed.data;
    // retryUnique: повтор уже применённого requestId после чужой смены
    // победителя упирается в уникальность requestId и отдаёт понятный отказ.
    let wasOpen = false;
    const result = await serializable(
      this.db,
      async (tx) => {
        const auction = await this.mustLoadLot(tx, auctionId);
        wasOpen = auction.status === 'OPEN';
        this.assertCanDecide(actor, 'Назначить победителя');
        if (auction.status === 'CANCELLED')
          throw new ConflictException('Отменённый лот не меняется');
        const winner = await tx.member.findUnique({ where: { id: input.winnerId } });
        if (!winner) throw new NotFoundException('Получатель не найден');

        const itemName = auction.lootDrop.item.name;

        // Повтор запроса: тот же получатель и цена уже зафиксированы — у лота
        // в ожидании выдачи и у завершённого.
        if (
          (auction.status === 'CLOSED' || auction.status === 'PENDING_HANDOFF') &&
          auction.award &&
          auction.award.winnerId === winner.id &&
          auction.award.finalPrice === input.price
        ) {
          return this.result({ ...auction }, lotAwardRow(winner, auction.award), null, true);
        }

        const spent =
          auction.status === 'OPEN'
            ? null // торги остановлены назначением — записей выдачи ещё не было
            : auction.award; // завершённый лот: выдано раньше, вернём прежнему

        // Отметка о передаче принадлежит получателю (#388): подтверждение для
        // прежнего не засчитывается за нового — тот ждёт своего. Лот без
        // записи выдачи (завершён без ставок) получает её назначением.
        const recipientChanged = auction.award !== null && auction.award.winnerId !== winner.id;
        const winnerRevision = (auction.award?.winnerRevision ?? 0) + Number(recipientChanged);
        const awaiting = auction.status === 'OPEN' || !auction.award || recipientChanged;
        const handoffReset = { handedOffAt: null, handedOffById: null, handedOffByAdmin: false };
        const awardData = {
          winnerId: winner.id,
          finalPrice: input.price,
          markupPct: 0,
          discountPct: 0,
        };

        if (auction.status === 'OPEN') {
          await tx.auction.update({
            where: { id: auctionId },
            data: { status: 'PENDING_HANDOFF' },
          });
          await tx.lootAward.create({ data: { auctionId, ...awardData } });
        } else if (auction.award) {
          await tx.lootAward.update({
            where: { auctionId },
            data: recipientChanged ? { ...awardData, ...handoffReset, winnerRevision } : awardData,
          });
          if (recipientChanged) {
            await tx.auction.update({
              where: { id: auctionId },
              data: { status: 'PENDING_HANDOFF' },
            });
          }
        } else {
          // завершён без ставок (план 6, п. 9) — выдача назначается вручную
          await tx.lootAward.create({ data: { auctionId, ...awardData } });
          await tx.auction.update({
            where: { id: auctionId },
            data: { status: 'PENDING_HANDOFF' },
          });
        }

        // Возврат прежнему победителю — раньше списания с нового (план 6, п. 8).
        let refund: LotManageResult['refund'] = null;
        if (spent && spent.finalPrice > 0) {
          await this.spendEntry(
            tx,
            `auction-award-refund:${auctionId}:${input.requestId}`,
            spent.winnerId,
            spent.finalPrice,
            auctionId,
            `Возврат траты: победитель лота «${itemName}» изменён вручную`,
          );
          refund = {
            memberId: spent.winnerId,
            memberName: spent.winner.nickname,
            amount: spent.finalPrice,
          };
        }
        if (input.price > 0) {
          await this.spendEntry(
            tx,
            `auction-award:${auctionId}:${input.requestId}`,
            winner.id,
            -input.price,
            auctionId,
            `Трата на аукционе: «${itemName}» за ${input.price} (победитель назначен вручную)`,
          );
        }

        await this.audit(
          tx,
          actor,
          'AUCTION_ASSIGN_WINNER',
          auctionId,
          `Лот «${itemName}»: победитель назначен вручную — ${winner.nickname} за ${input.price} ДКП` +
            (auction.status === 'OPEN' ? ' (торги остановлены)' : '') +
            (refund ? `; прежнему победителю возвращено ${refund.amount} ДКП` : '') +
            (awaiting ? '; предмет ожидает выдачи' : ''),
          input.comment,
        );
        await enqueueLotResult(
          tx as unknown as Prisma.TransactionClient,
          auctionId,
          `assign:${input.requestId}`,
          {
            kind: 'awarded',
            itemName,
            winnerName: winner.nickname,
            price: input.price,
            correction: auction.status !== 'OPEN',
          },
        );
        const outboxTx = tx as unknown as Prisma.TransactionClient;
        if (!auction.award || recipientChanged) {
          if (auction.award) {
            await cancelDiscordWinnerDm(outboxTx, auctionId, auction.award.winnerRevision ?? 0);
          }
          await enqueueDiscordLotDm(outboxTx, winner.id, {
            kind: 'DM_WON',
            auctionId,
            winnerRevision,
          });
          await enqueueTelegramLot(
            tx as unknown as Prisma.TransactionClient,
            winner.id,
            auctionId,
            {
              kind: 'WON',
              winnerRevision,
            },
          );
        }
        return this.result(
          { ...auction, status: awaiting ? 'PENDING_HANDOFF' : auction.status },
          lotAwardRow(winner, {
            ...awardData,
            handedOffAt: recipientChanged ? null : (auction.award?.handedOffAt ?? null),
            handedOffBy: recipientChanged ? null : (auction.award?.handedOffBy ?? null),
            handedOffByAdmin: !recipientChanged && (auction.award?.handedOffByAdmin ?? false),
          }),
          refund,
          false,
        );
      },
      true,
    );
    // Назначение остановило торги — событие закрытия; смена победителя
    // завершённого лота — обновление лота. Повтор (repeated) молчит (#97).
    if (!result.repeated) {
      if (wasOpen) this.events.lotClosed(auctionId, result.winner, 'ASSIGNED');
      else this.events.lotUpdated(auctionId, result.lot, result.winner);
    }
    return result;
  }

  /**
   * Подтверждение фактической передачи предмета (issue #388, план 2.4/2.6 и 6,
   * п. 8; решение 28) — Глава, Админ или любой Офицер, в том числе у лота вне
   * ивента. Запрос называет получателя: если победителя тем временем
   * переназначили, подтверждение для прежнего отклоняется. Повтор (второй
   * оператор, повторное нажатие) не создаёт ни аудита, ни сообщения —
   * возвращается уже зафиксированный результат. Автор и время сохраняются
   * в записи выдачи; ДКП не меняется — списание выполнено при окончании
   * торгов один раз.
   */
  async confirmHandoff(
    auctionId: string,
    body: unknown,
    actor: ManageActor,
  ): Promise<LotHandoffResult> {
    const parsed = confirmLotHandoffSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Укажите получателя');
    }
    const recipientId = parsed.data.winnerId;
    const result = await serializable(this.db, async (tx) => {
      await this.lockLot(tx, auctionId);
      const now = this.now();
      const auction = await this.mustLoadLot(tx, auctionId);
      // Право проверяет сервер независимо от интерфейса (план 2.6).
      if (
        !can(
          { rank: actor.rank as never, isAdmin: actor.isAdmin, memberId: actor.memberId },
          'auctions.confirm_handoff',
        )
      ) {
        throw new ForbiddenException('Подтвердить выдачу может Офицер, Глава или Админ');
      }

      const lot = { status: auction.status as LotStatus, award: auction.award };
      if (lot.award && isLotHandoffConfirmed(lot, recipientId)) {
        return {
          lot: this.toLotRow(auction),
          winner: lotAwardRow(lot.award.winner, lot.award),
          repeated: true,
        };
      }
      const rejection = checkLotHandoffAllowed(lot, recipientId);
      // Правило называет отказ и для лота без записи выдачи (NO_WINNER).
      if (rejection || lot.award === null) {
        throw new ConflictException(HANDOFF_REJECTIONS[rejection ?? 'NO_WINNER']);
      }
      const award = lot.award;
      const author =
        actor.memberId === null
          ? null
          : await tx.member.findUnique({ where: { id: actor.memberId } });
      await tx.lootAward.update({
        where: { auctionId },
        data: { handedOffAt: now, handedOffById: actor.memberId, handedOffByAdmin: actor.isAdmin },
      });
      const updated = await tx.auction.update({
        where: { id: auctionId },
        data: { status: 'CLOSED' },
      });
      // Аудит — сам факт: причина не нужна, автор и время хранит запись выдачи.
      await tx.auditLog.create({
        data: {
          actorMemberId: actor.memberId,
          actorIsAdmin: actor.isAdmin,
          action: 'AUCTION_HANDOFF_CONFIRM',
          entityType: 'Auction',
          entityId: auctionId,
          comment:
            `Лот «${auction.lootDrop.item.name}»: выдача подтверждена — ` +
            `получатель ${award.winner.nickname}, ${award.finalPrice} ДКП`,
        },
      });
      await enqueueLotHandoff(
        tx as unknown as Prisma.TransactionClient,
        auctionId,
        `${award.winnerId}:${now.getTime()}`,
        { itemName: auction.lootDrop.item.name, winnerName: award.winner.nickname },
      );
      return {
        lot: this.toLotRow(updated),
        winner: lotAwardRow(award.winner, {
          ...award,
          handedOffAt: now,
          handedOffBy: author,
          handedOffByAdmin: actor.isAdmin,
        }),
        repeated: false,
      };
    });
    // Подтверждение — обновление лота после фиксации (issue #97); повтор молчит.
    if (!result.repeated) this.events.lotUpdated(auctionId, result.lot, result.winner);
    return result;
  }

  private async mustLoadLot(tx: ManageTx, auctionId: string): Promise<StoredAuction> {
    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
      include: {
        lootDrop: { include: { item: true } },
        bids: { include: { member: true } },
        award: { include: { winner: true, handedOffBy: { select: { nickname: true } } } },
      },
    });
    if (!auction) throw new NotFoundException('Лот не найден');
    return auction;
  }

  /**
   * Строка лота блокируется до чтения и проверок — той же командой, что
   * начинает приём ставки (#161). Ставка и ручное действие выстраиваются
   * в очередь, а не гонятся: снятие ставок и сброс таймеров перезапуска
   * либо уходят раньше ставки, либо перечитывают её состояние на повторе.
   */
  private async lockLot(tx: ManageTx, auctionId: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "Auction" WHERE "id" = ${auctionId} FOR UPDATE`;
  }

  /**
   * Продление — управляющим ивента лота (план 2.6 и 6, п. 8): матрица прав
   * продления не менялась, #386 перевёл на Главу/Админа только отмену.
   * Лот вне ивента (#137): ивента и РЛ нет — управляют Глава/Админ.
   */
  private async assertCanConduct(
    tx: ManageTx,
    auction: StoredAuction,
    actor: ManageActor,
    action: string,
  ) {
    if (auction.lootDrop.eventId === null) {
      this.assertCanDecide(actor, action);
      return;
    }
    const event = await tx.event.findUnique({
      where: { id: auction.lootDrop.eventId },
    });
    if (!event) throw new NotFoundException('Ивент лота не найден');
    const allowed = can(
      { rank: actor.rank as never, isAdmin: actor.isAdmin, memberId: actor.memberId },
      'events.conduct',
      event,
    );
    if (!allowed) throw new ForbiddenException(`${action} может управляющий ивента`);
  }

  /**
   * Отмена, перезапуск, досрочное завершение и ручной победитель — только
   * Глава/Админ (план 6, п. 8; отмена и перезапуск — #386).
   */
  private assertCanDecide(actor: ManageActor, action: string) {
    if (!canDecideLotOutcome({ rank: actor.rank as never, isAdmin: actor.isAdmin })) {
      throw new ForbiddenException(`${action} может только Глава или Админ`);
    }
  }

  /** Запись журнала ДКП: append-only, requestId защищает от дублей. */
  private spendEntry(
    tx: ManageTx,
    requestId: string,
    memberId: string,
    amount: number,
    auctionId: string,
    comment: string,
  ) {
    return tx.dkpEntry.create({
      data: { requestId, memberId, type: 'AUCTION_SPEND', amount, auctionId, comment },
    });
  }

  /** Аудит ручного действия: автор, объект и обязательная причина (план 2.9). */
  private audit(
    tx: ManageTx,
    actor: ManageActor,
    action: string,
    auctionId: string,
    fact: string,
    reason: string,
  ) {
    return tx.auditLog.create({
      data: {
        actorMemberId: actor.memberId,
        actorIsAdmin: actor.isAdmin,
        action,
        entityType: 'Auction',
        entityId: auctionId,
        comment: `${fact}. Причина: ${reason}`,
      },
    });
  }

  private toLotRow(auction: StoredAuction): AuctionLotRow {
    return {
      id: auction.id,
      status: auction.status as LotStatus,
      property: auction.property,
      startPrice: auction.startPrice,
      step: auction.step,
      timerKind: auction.timerFromFirstBid
        ? ('FIRST_BID' as LotTimerKind)
        : ('OPENING' as LotTimerKind),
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

  private result(
    auction: StoredAuction,
    winner: LotManageResult['winner'],
    refund: LotManageResult['refund'],
    repeated: boolean,
  ): LotManageResult {
    return { lot: this.toLotRow(auction), winner, refund, repeated };
  }
}

/** Наценка и скидка в комментарии журнала (пусто — чистая цена). */
function priceModifiers(bid: { markupPct: number; discountPct: number }): string {
  const parts: string[] = [];
  if (bid.markupPct > 0) parts.push(`с наценкой ${bid.markupPct}%`);
  if (bid.discountPct > 0) parts.push(`со скидкой ${bid.discountPct}%`);
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/** Отказы подтверждения выдачи — словами для интерфейса (план 6, п. 8). */
const HANDOFF_REJECTIONS: Record<LotHandoffRejection, string> = {
  LOT_CANCELLED: 'Отменённый лот не меняется',
  LOT_TRADING: 'Торги ещё идут — выдачу подтверждают после их окончания',
  NO_WINNER: 'Лот завершился без победителя — выдавать нечего',
  RECIPIENT_CHANGED: 'Победитель лота изменён — подтвердите выдачу новому получателю',
  LOT_NOT_AWAITING: 'Лот уже завершён — подтверждение выдачи не требуется',
};
