import type { Prisma } from '@prisma/client';
import { telegramConfig } from './telegram-config';

type LotEvent = { kind: 'OUTBID'; bidId: string } | { kind: 'WON'; winnerRevision: number };

export async function enqueueTelegramLot(
  tx: Prisma.TransactionClient,
  memberId: string,
  auctionId: string,
  event: LotEvent,
): Promise<void> {
  const config = telegramConfig();
  if (!config) return;

  if (event.kind === 'WON') {
    await tx.telegramNotification.updateMany({
      where: {
        auctionId,
        botId: config.botId,
        kind: 'WON',
        status: 'PENDING',
        winnerRevision: { lt: event.winnerRevision },
      },
      data: { status: 'CANCELLED' },
    });
  }
  const link = await tx.telegramLink.findFirst({
    where: {
      memberId,
      member: { blockedAt: null },
      botId: config.botId,
      blockedAt: null,
      ...(event.kind === 'OUTBID' ? { outbid: true } : { won: true }),
    },
    select: { id: true },
  });
  if (!link) return;

  const key = event.kind === 'OUTBID' ? event.bidId : event.winnerRevision;
  const id = `${config.botId}:${event.kind}:${auctionId}:${memberId}:${key}`;
  const now = new Date();
  await tx.telegramNotification.upsert({
    where: { id },
    create: {
      id,
      botId: config.botId,
      memberId,
      targetId: link.id,
      auctionId,
      createdAt: now,
      availableAt: now,
      ...event,
    },
    update: {},
  });
}
