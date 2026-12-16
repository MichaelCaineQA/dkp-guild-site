import type { DiscordDmRecipient, DiscordNotification, Prisma } from '@prisma/client';
import { dmPreferenceKeys, dmPreferences, LOT_DM_LEAD_MS } from './discord-dm-outbox';
import { renderDiscordEventDm } from './discord-extra-dms';

export async function renderDiscordDm(
  tx: Prisma.TransactionClient,
  item: DiscordNotification,
  recipient: DiscordDmRecipient,
  webUrl: string,
  now: Date,
) {
  if (item.kind === 'DM_TEST') return 'Проверка связи с сайтом гильдии. Личные сообщения работают.';
  if (recipient.blockedAt) return null;
  if (item.kind === 'DM_OPEN') return dmPreferenceKeys.some((key) => recipient[key]) ? '' : null;

  const outbid = item.kind === 'DM_OUTBID';
  const preference = dmPreferenceKeys.find((key) => dmPreferences[key].kind === item.kind);
  if (
    !preference ||
    !recipient[preference] ||
    item.dmPreferenceRevision !== recipient[dmPreferences[preference].revision] ||
    !item.subjectId
  )
    return null;
  if (item.kind === 'DM_EVENT_REMINDER')
    return renderDiscordEventDm(
      tx,
      { subjectId: item.subjectId, dmSubjectAt: item.dmSubjectAt },
      recipient.memberId,
      now,
      webUrl,
    );
  const lot = await tx.auction.findUnique({
    where: { id: item.subjectId },
    select: {
      status: true,
      endsAt: true,
      timerFromFirstBid: true,
      roundStartedAt: true,
      startPrice: true,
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

  if (item.kind === 'DM_WISH') {
    if (lot.status !== 'OPEN' || (lot.endsAt && lot.endsAt <= now)) return null;
    return `Выставили желаемый предмет «${name}». Стартовая цена — ${lot.startPrice} ДКП.\n${url}`;
  }
  if (item.kind === 'DM_LOT_ENDING') {
    if (
      lot.status !== 'OPEN' ||
      lot.timerFromFirstBid ||
      !lot.endsAt ||
      lot.endsAt <= now ||
      lot.roundStartedAt?.getTime() !== item.dmSubjectAt?.getTime()
    )
      return null;
    const bid = await tx.bid.findFirst({
      where: { auctionId: item.subjectId, memberId: recipient.memberId },
      select: { id: true },
    });
    if (!bid) return null;
    const due = new Date(+lot.endsAt - LOT_DM_LEAD_MS);
    if (due > now) return due;
    return `Торги по лоту «${name}» скоро закончатся (<t:${Math.floor(+lot.endsAt / 1000)}:R>).\n${url}`;
  }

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
