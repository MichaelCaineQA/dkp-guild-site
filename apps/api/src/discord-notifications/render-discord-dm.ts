import type { DiscordDmRecipient, DiscordNotification, Prisma } from '@prisma/client';

export async function renderDiscordDm(
  tx: Prisma.TransactionClient,
  item: DiscordNotification,
  recipient: DiscordDmRecipient,
  webUrl: string,
  now: Date,
) {
  if (item.kind === 'DM_TEST') return 'Проверка связи с сайтом гильдии. Личные сообщения работают.';
  if (recipient.blockedAt) return null;
  if (item.kind === 'DM_OPEN') return recipient.outbid || recipient.won ? '' : null;

  const outbid = item.kind === 'DM_OUTBID';
  const subscribed = outbid
    ? recipient.outbid && item.dmPreferenceRevision === recipient.outbidRevision
    : item.kind === 'DM_WON' &&
      recipient.won &&
      item.dmPreferenceRevision === recipient.wonRevision;
  if (!subscribed || !item.subjectId) return null;
  const lot = await tx.auction.findUnique({
    where: { id: item.subjectId },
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
  if (!lot) return null;
  const url = new URL('/auction', webUrl);
  url.searchParams.set('lot', item.subjectId);
  const name = lot.lootDrop.item.name;

  if (!outbid) {
    const award = lot.award;
    if (
      lot.status !== 'PENDING_HANDOFF' ||
      !award ||
      award.winnerId !== recipient.memberId ||
      award.winnerRevision !== item.dmWinnerRevision ||
      award.handedOffAt
    )
      return null;
    return `Вы выиграли лот «${name}». Списано ${award.finalPrice} ДКП. Ожидает выдачи.\n${url}`;
  }

  if (
    lot.status !== 'OPEN' ||
    lot.timerFromFirstBid ||
    !lot.endsAt ||
    lot.endsAt <= now ||
    !item.dmBidId
  )
    return null;
  // Restart removes the previous round's bids. A later bid by this member
  // means they regained the lead, so this earlier loss is obsolete.
  const bid = await tx.bid.findUnique({
    where: { id: item.dmBidId },
    select: { auctionId: true, amount: true, memberId: true },
  });
  if (bid?.auctionId !== item.subjectId || bid.memberId === recipient.memberId) return null;
  const regained = await tx.bid.findFirst({
    where: { auctionId: item.subjectId, memberId: recipient.memberId, amount: { gt: bid.amount } },
    select: { id: true },
  });
  if (regained) return null;
  return `Вашу ставку на лот «${name}» перебили. Новая ставка — ${bid.amount} ДКП.\n${url}`;
}
