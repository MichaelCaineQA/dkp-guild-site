import type { Prisma } from '@prisma/client';
import { enqueueWishDms } from './discord-extra-dms';

type LotResult =
  | { kind: 'cancelled'; itemName: string }
  | { kind: 'no-winner'; itemName: string; earlyCloseReason?: string }
  | {
      kind: 'awarded';
      itemName: string;
      winnerName: string;
      price: number;
      correction: boolean;
      earlyCloseReason?: string;
    }
  /** Факт передачи предмета (#388): итог торгов уже опубликован своим сообщением. */
  | { kind: 'handed-off'; itemName: string; winnerName: string };

/** Сообщения цепочки лота в канале лотов: анонс, итог торгов (и исправления), факт передачи. */
export const LOT_NOTIFICATION_KINDS = ['LOT_CREATED', 'LOT_RESULT', 'LOT_HANDOFF'] as const;

/** Канал лотов сохранённой настройки (#279); null — уведомления лотов выключены. */
async function lotChannel(tx: Prisma.TransactionClient, guildId: string): Promise<string | null> {
  const stored = await tx.setting.findUnique({ where: { key: 'discord.channels' } });
  const value = stored?.value;
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.guildId !== guildId)
    return null;
  const channels = value.channels;
  if (!channels || typeof channels !== 'object' || Array.isArray(channels)) return null;
  const channelId = channels.lots;
  return typeof channelId === 'string' && /^\d+$/.test(channelId) ? channelId : null;
}

/**
 * Курсор цепочки лота (#281): строка блокируется до конца транзакции, поэтому
 * сообщения одного лота выстраиваются по событиям и ждут отправки предыдущего.
 */
async function lockLotCursor(tx: Prisma.TransactionClient, guildId: string, auctionId: string) {
  const cursorKey = `${guildId}:${auctionId}`;
  await tx.$executeRaw`INSERT INTO "DiscordLotCursor" ("auctionId") VALUES (${cursorKey}) ON CONFLICT DO NOTHING`;
  const cursor = await tx.$queryRaw<{ lastNotificationId: string | null }[]>`
    SELECT "lastNotificationId" FROM "DiscordLotCursor" WHERE "auctionId" = ${cursorKey} FOR UPDATE`;
  return { cursorKey, predecessorId: cursor[0]?.lastNotificationId ?? null };
}

/** Пользовательский текст в сообщении Discord — одной строкой и без разметки. */
function escapeDiscordText(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]<>|~]/g, '\\$&');
}

function auctionUrl(): string {
  return new URL('/auction', process.env.WEB_URL ?? 'http://localhost:3000').toString();
}

/** Called in the result transaction; only the confirmed public result enters the outbox. */
export async function enqueueLotResult(
  tx: Prisma.TransactionClient,
  auctionId: string,
  resultKey: string,
  result: LotResult,
): Promise<void> {
  const guildId = process.env.DISCORD_GUILD_ID;
  if (!guildId || !/^\d+$/.test(guildId)) return;
  const cancelStale = async () => {
    await tx.discordNotification.updateMany({
      where: {
        guildId,
        subjectId: auctionId,
        kind: { in: [...LOT_NOTIFICATION_KINDS] },
        status: 'PENDING',
      },
      data: { status: 'CANCELLED' },
    });
  };
  if (!process.env.DISCORD_BOT_TOKEN) {
    await cancelStale();
    return;
  }
  const channelId = await lotChannel(tx, guildId);
  if (!channelId) {
    await cancelStale();
    return;
  }
  const id =
    result.kind === 'handed-off'
      ? `lot-handoff:${guildId}:${auctionId}:${resultKey}`
      : `lot-result:${guildId}:${auctionId}:${resultKey}`;
  const { cursorKey, predecessorId } = await lockLotCursor(tx, guildId, auctionId);
  if (await tx.discordNotification.findUnique({ where: { id }, select: { id: true } })) return;
  const title =
    result.kind === 'handed-off'
      ? 'Предмет передан'
      : result.kind === 'awarded' && result.correction
        ? 'Исправление итога лота'
        : 'Итог лота';
  const outcome =
    result.kind === 'cancelled'
      ? 'Статус: отменён'
      : result.kind === 'no-winner'
        ? 'Статус: закрыт без победителя'
        : result.kind === 'handed-off'
          ? `Получатель: ${escapeDiscordText(result.winnerName)}`
          : `Победитель: ${escapeDiscordText(result.winnerName)}\nЦена: ${result.price} ДКП`;
  const earlyClose =
    'earlyCloseReason' in result && result.earlyCloseReason
      ? `\nЛот завершён досрочно\nПричина: ${escapeDiscordText(result.earlyCloseReason)}`
      : '';
  const content = `${title}\nПредмет: ${escapeDiscordText(result.itemName)}\n${outcome}${earlyClose}\nАукцион: ${auctionUrl()}`;
  await tx.discordNotification.create({
    data: {
      id,
      guildId,
      channelId,
      subjectId: auctionId,
      predecessorId,
      kind: result.kind === 'handed-off' ? 'LOT_HANDOFF' : 'LOT_RESULT',
      content,
    },
  });
  await tx.discordLotCursor.update({
    where: { auctionId: cursorKey },
    data: { lastNotificationId: id },
  });
}

/**
 * Анонс нового лота (#390) — первое сообщение цепочки лота (#281) с названием
 * предмета и стартовой ценой созданного лота, включая нулевую. Ставится
 * транзакцией создания лота: её откат не оставляет анонса, а итог торгов
 * ждёт его отправки. Ключ устойчив по лоту — повторная обработка того же лота
 * не создаёт второго анонса. Ставки, продление и перезапуск лота его не повторяют.
 */
export async function enqueueLotCreated(
  tx: Prisma.TransactionClient,
  auctionId: string,
  lot: { itemId?: string; itemName: string; startPrice: number; property?: string | null },
): Promise<void> {
  if (lot.itemId) await enqueueWishDms(tx, auctionId, lot.itemId);
  const guildId = process.env.DISCORD_GUILD_ID;
  if (!guildId || !/^\d+$/.test(guildId) || !process.env.DISCORD_BOT_TOKEN) return;
  const channelId = await lotChannel(tx, guildId);
  if (!channelId) return;
  const id = `lot-created:${guildId}:${auctionId}`;
  const { cursorKey, predecessorId } = await lockLotCursor(tx, guildId, auctionId);
  if (await tx.discordNotification.findUnique({ where: { id }, select: { id: true } })) return;
  const property = lot.property ? `\nСвойство: ${escapeDiscordText(lot.property)}` : '';
  const content =
    `На аукцион выставлен предмет „${escapeDiscordText(lot.itemName)}“. ` +
    `Стартовая цена — ${lot.startPrice} ДКП${property}\nАукцион: ${auctionUrl()}`;
  await tx.discordNotification.create({
    data: {
      id,
      guildId,
      channelId,
      subjectId: auctionId,
      predecessorId,
      kind: 'LOT_CREATED',
      content,
    },
  });
  await tx.discordLotCursor.update({
    where: { auctionId: cursorKey },
    data: { lastNotificationId: id },
  });
}

/**
 * Факт передачи предмета (#388, решение 28) — отдельное сообщение в той же
 * цепочке лота (#281): идёт после итога торгов и исправлений в порядке
 * событий, сам итог не повторяется.
 */
export function enqueueLotHandoff(
  tx: Prisma.TransactionClient,
  auctionId: string,
  key: string,
  handoff: { itemName: string; winnerName: string },
): Promise<void> {
  return enqueueLotResult(tx, auctionId, `handoff:${key}`, { kind: 'handed-off', ...handoff });
}
