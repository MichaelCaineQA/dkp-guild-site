import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma, TelegramNotification, TelegramNotificationStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { confirmationCode, telegramConfig, type TelegramConfig } from './telegram-config';
import { lockTelegramMember } from './telegram-profile.service';

type Message = { chatId: string; text: string; lotUrl?: string };
type Delivery = {
  status: TelegramNotificationStatus;
  blocked?: boolean;
  retryAfter?: number;
};

const MAX_ATTEMPTS = 5;

async function send(config: TelegramConfig, message: Message): Promise<Delivery> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${config.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({
        chat_id: message.chatId,
        text: message.text,
        ...(message.lotUrl && {
          reply_markup: { inline_keyboard: [[{ text: 'Открыть лот', url: message.lotUrl }]] },
        }),
      }),
    });
    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      error_code?: number;
      parameters?: { retry_after?: number };
    } | null;
    if (response.ok && data?.ok === true) return { status: 'SENT' };
    const code = data?.error_code ?? response.status;
    if (code === 403) return { status: 'FAILED', blocked: true };
    if (code === 429) {
      const seconds = data?.parameters?.retry_after;
      return {
        status: 'PENDING',
        retryAfter:
          typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0
            ? seconds * 1000
            : 60_000,
      };
    }
    if (!data || code >= 500 || code === 408) return { status: 'PENDING' };
    return { status: 'FAILED' };
  } catch {
    // Network exceptions can contain the bot API URL, so never report them verbatim.
    return { status: 'PENDING' };
  }
}

async function renderLot(
  tx: Prisma.TransactionClient,
  item: TelegramNotification,
  config: TelegramConfig,
  chatId: string,
  now: Date,
): Promise<Message | null> {
  if (!item.auctionId) return null;
  const auction = await tx.auction.findUnique({
    where: { id: item.auctionId },
    select: {
      status: true,
      endsAt: true,
      timerFromFirstBid: true,
      lootDrop: { select: { item: { select: { name: true } } } },
      award: {
        select: { winnerId: true, winnerRevision: true, finalPrice: true, handedOffAt: true },
      },
    },
  });
  if (!auction) return null;

  const name = auction.lootDrop.item.name;
  const lotUrl = `${config.webUrl}/auction?lot=${encodeURIComponent(item.auctionId)}`;
  if (item.kind === 'WON') {
    const award = auction.award;
    if (
      auction.status !== 'PENDING_HANDOFF' ||
      !award ||
      award.winnerId !== item.memberId ||
      award.winnerRevision !== item.winnerRevision ||
      award.handedOffAt
    )
      return null;
    return {
      chatId,
      lotUrl,
      text: `Вы выиграли лот «${name}». Списано ${award.finalPrice} ДКП. Ожидает выдачи.`,
    };
  }

  if (
    auction.status !== 'OPEN' ||
    auction.timerFromFirstBid ||
    !auction.endsAt ||
    auction.endsAt <= now ||
    !item.bidId
  )
    return null;

  // Restart deletes the old round's bids. Bids strictly increase within a round,
  // so any later bid by this player means they regained the lead at least once.
  const bid = await tx.bid.findUnique({ where: { id: item.bidId }, select: { amount: true } });
  if (!bid) return null;
  const regained = await tx.bid.findFirst({
    where: { auctionId: item.auctionId, memberId: item.memberId, amount: { gt: bid.amount } },
    select: { id: true },
  });
  if (regained) return null;
  return {
    chatId,
    lotUrl,
    text: `Вашу ставку на лот «${name}» перебили. Новая ставка — ${bid.amount} ДКП.`,
  };
}

@Injectable()
export class TelegramDeliveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelegramDeliveryService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    if (!telegramConfig()) return;
    this.timer = setInterval(() => void this.run(), 1000);
    this.timer.unref();
    void this.run();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async run(at?: Date) {
    const config = telegramConfig();
    if (!config || this.running) return;
    this.running = true;
    try {
      await this.db.$executeRaw`
        INSERT INTO "TelegramDeliveryGate" ("botId", "resumeAt") VALUES (${config.botId}, ${new Date(0)})
        ON CONFLICT ("botId") DO NOTHING
      `;
      await this.db.$transaction(
        async (tx) => {
          const now = at ?? new Date();
          const [gate] = await tx.$queryRaw<{ resumeAt: Date }[]>`
          SELECT "resumeAt" FROM "TelegramDeliveryGate"
          WHERE "botId" = ${config.botId} FOR UPDATE SKIP LOCKED
        `;
          if (!gate || gate.resumeAt > now) return;
          const queued = await tx.telegramNotification.findFirst({
            where: { botId: config.botId, status: 'PENDING', availableAt: { lte: now } },
            orderBy: [{ availableAt: 'asc' }, { createdAt: 'asc' }],
            select: { id: true, memberId: true },
          });
          if (!queued) return;

          // Unlink and preference changes use the same lock. Wait for any commit
          // before selecting the recipient, then finish the send before releasing it.
          const active = await lockTelegramMember(tx, queued.memberId);
          const item = await tx.telegramNotification.findUnique({ where: { id: queued.id } });
          if (item?.status !== 'PENDING') return;
          const message = active ? await this.render(tx, item, config, at ?? new Date()) : null;
          if (!message) {
            await tx.telegramNotification.update({
              where: { id: item.id },
              data: { status: 'CANCELLED' },
            });
            return;
          }

          const outcome = await send(config, message);
          const attempts = item.attempts + 1;
          const delay = Math.max(outcome.retryAfter ?? 0, 1000 * 2 ** attempts);
          const availableAt = new Date((at ?? new Date()).getTime() + delay);
          if (outcome.retryAfter) {
            await tx.telegramDeliveryGate.update({
              where: { botId: config.botId },
              data: { resumeAt: availableAt },
            });
          }
          if (
            item.kind !== 'CONFIRM' &&
            (outcome.blocked || (item.kind === 'TEST' && outcome.status === 'SENT'))
          ) {
            await tx.telegramLink.updateMany({
              where: { id: item.targetId },
              data: { blockedAt: outcome.blocked ? now : null },
            });
          }
          const status =
            outcome.status === 'PENDING' && attempts >= MAX_ATTEMPTS ? 'FAILED' : outcome.status;
          await tx.telegramNotification.updateMany({
            where: { id: item.id, status: 'PENDING' },
            data: { status, attempts, availableAt },
          });
        },
        { timeout: 15_000 },
      );
    } catch {
      this.logger.error('Ошибка обработки очереди Telegram');
    } finally {
      this.running = false;
    }
  }

  private async render(
    tx: Prisma.TransactionClient,
    item: TelegramNotification,
    config: TelegramConfig,
    now: Date,
  ): Promise<Message | null> {
    if (item.kind === 'CONFIRM') {
      const pending = await tx.telegramChallenge.findUnique({ where: { memberId: item.memberId } });
      if (
        !pending?.chatId ||
        pending.id !== item.targetId ||
        pending.botId !== config.botId ||
        pending.expiresAt <= now
      ) {
        return null;
      }
      const code = confirmationCode(config.secret, pending.id);
      return {
        chatId: pending.chatId,
        text: `Код подтверждения Telegram: ${code}. Введите его в своём профиле на сайте гильдии.`,
      };
    }
    const link = await tx.telegramLink.findUnique({ where: { memberId: item.memberId } });
    if (!link || link.id !== item.targetId || link.botId !== config.botId) return null;
    if (item.kind === 'TEST') {
      return { chatId: link.chatId, text: 'Проверка связи с сайтом гильдии. Telegram подключён.' };
    }
    if (link.blockedAt || (item.kind === 'OUTBID' ? !link.outbid : !link.won)) return null;
    return renderLot(tx, item, config, link.chatId, now);
  }
}
