import { absenceCoversEvent, isEventInvitee } from '@dkp/shared';
import type { DiscordDmRecipient, Prisma } from '@prisma/client';
import {
  discordDmConfig,
  dmPreferences,
  EVENT_DM_LEAD_MS,
  isDiscordDmAllowed,
  LOT_DM_LEAD_MS,
  type DiscordDmConfig,
} from './discord-dm-outbox';

type ExtraPreference = 'wish' | 'lotEnding' | 'eventReminder';
type Db = Pick<
  Prisma.TransactionClient,
  | 'discordDmRecipient'
  | 'discordNotification'
  | 'auction'
  | 'event'
  | 'member'
  | 'absence'
  | 'eventSignup'
>;
const eventDetails = {
  id: true,
  name: true,
  status: true,
  participation: true,
  scope: true,
  kpId: true,
  packId: true,
  startsAt: true,
  endsAt: true,
} satisfies Prisma.EventSelect;
type ReminderEvent = Prisma.EventGetPayload<{ select: typeof eventDetails }>;

async function subscribers(db: Db, config: DiscordDmConfig, preference: ExtraPreference) {
  const rows = await db.discordDmRecipient.findMany({
    where: {
      scope: config.scope,
      blockedAt: null,
      [preference]: true,
      member: { blockedAt: null, user: { discordId: { not: null } } },
    },
    include: { member: { select: { user: { select: { discordId: true } } } } },
  });
  return rows.filter(
    (row) =>
      row.member.user?.discordId === row.discordId && isDiscordDmAllowed(config, row.discordId),
  );
}

function notification(
  config: DiscordDmConfig,
  recipient: DiscordDmRecipient,
  preference: ExtraPreference,
  subjectId: string,
  subjectAt?: Date | null,
): Prisma.DiscordNotificationCreateManyInput {
  const { kind, revision } = dmPreferences[preference];
  return {
    id: `discord:${kind}:${recipient.id}:${subjectId}:${subjectAt?.getTime() ?? 0}`,
    guildId: config.guildId,
    dmRecipientId: recipient.id,
    dmPreferenceRevision: recipient[revision],
    content: '',
    kind,
    subjectId,
    dmSubjectAt: subjectAt,
  };
}

export async function enqueueWishDms(tx: Db, auctionId: string, itemId: string) {
  const config = discordDmConfig();
  if (!config) return;
  const recipients = await tx.discordDmRecipient.findMany({
    where: {
      scope: config.scope,
      blockedAt: null,
      wish: true,
      member: {
        blockedAt: null,
        OR: [{ preferredItemId: itemId }, { preferredArchbossItemId: itemId }],
      },
    },
    include: { member: { select: { user: { select: { discordId: true } } } } },
  });
  const data = recipients
    .filter(
      (row) =>
        row.member.user?.discordId === row.discordId && isDiscordDmAllowed(config, row.discordId),
    )
    .map((row) => notification(config, row, 'wish', auctionId));
  if (data.length) await tx.discordNotification.createMany({ data, skipDuplicates: true });
}

async function attendingMembers(db: Db, event: ReminderEvent, ids: string[]) {
  if (event.participation === 'VOLUNTARY') {
    const signups = await db.eventSignup.findMany({
      where: { eventId: event.id, memberId: { in: ids } },
      select: { memberId: true },
    });
    return new Set(signups.map((signup) => signup.memberId));
  }
  const [members, absences] = await Promise.all([
    db.member.findMany({
      where: { id: { in: ids }, blockedAt: null },
      select: { id: true, packId: true, directKpId: true, pack: { select: { kpId: true } } },
    }),
    db.absence.findMany({
      where: {
        memberId: { in: ids },
        status: 'ACTIVE',
        OR: [
          { eventId: event.id },
          { eventId: null, dateFrom: { lte: event.endsAt }, dateTo: { gte: event.startsAt } },
        ],
      },
      select: { memberId: true, eventId: true, dateFrom: true, dateTo: true, eligibleFrom: true },
    }),
  ]);
  const absent = new Set(
    absences
      .filter(
        (absence) =>
          absence.eventId === event.id || absenceCoversEvent(absence, event.startsAt, event.endsAt),
      )
      .map((absence) => absence.memberId),
  );
  return new Set(
    members
      .filter(
        (member) =>
          !absent.has(member.id) &&
          isEventInvitee(event, {
            ...member,
            kpId: member.pack?.kpId ?? member.directKpId,
          }),
      )
      .map((member) => member.id),
  );
}

export async function scanDiscordDmReminders(db: Db, config: DiscordDmConfig, now: Date) {
  const [lotSubscribers, eventSubscribers] = await Promise.all([
    subscribers(db, config, 'lotEnding'),
    subscribers(db, config, 'eventReminder'),
  ]);
  const data: Prisma.DiscordNotificationCreateManyInput[] = [];
  if (lotSubscribers.length) {
    const lots = await db.auction.findMany({
      where: {
        status: 'OPEN',
        timerFromFirstBid: false,
        endsAt: { gt: now, lte: new Date(+now + LOT_DM_LEAD_MS) },
        bids: { some: { memberId: { in: lotSubscribers.map((row) => row.memberId) } } },
      },
      select: {
        id: true,
        roundStartedAt: true,
        bids: { select: { memberId: true }, distinct: ['memberId'] },
      },
    });
    for (const lot of lots) {
      const bidders = new Set(lot.bids.map((bid) => bid.memberId));
      for (const row of lotSubscribers) {
        if (bidders.has(row.memberId))
          data.push(notification(config, row, 'lotEnding', lot.id, lot.roundStartedAt));
      }
    }
  }
  if (eventSubscribers.length) {
    const events = await db.event.findMany({
      where: { status: 'PLANNED', startsAt: { gt: now, lte: new Date(+now + EVENT_DM_LEAD_MS) } },
      select: eventDetails,
    });
    const ids = eventSubscribers.map((row) => row.memberId);
    for (const event of events) {
      const attending = await attendingMembers(db, event, ids);
      for (const row of eventSubscribers) {
        if (attending.has(row.memberId))
          data.push(notification(config, row, 'eventReminder', event.id, event.startsAt));
      }
    }
  }
  if (!data.length) return;
  await db.discordNotification.createMany({ data, skipDuplicates: true });
  const lotReminderIds = data
    .filter((item) => item.kind === 'DM_LOT_ENDING')
    .map((item) => item.id);
  if (lotReminderIds.length) {
    await db.discordNotification.updateMany({
      where: {
        id: { in: lotReminderIds },
        status: 'PENDING',
        lastError: 'DM_NOT_DUE',
        availableAt: { gt: now },
      },
      data: { availableAt: now, lastError: null },
    });
  }
}

export async function renderDiscordEventDm(
  db: Db,
  item: { subjectId: string; dmSubjectAt: Date | null },
  memberId: string,
  now: Date,
  webUrl: string,
) {
  const event = await db.event.findUnique({ where: { id: item.subjectId }, select: eventDetails });
  if (
    !event ||
    event.status !== 'PLANNED' ||
    +event.startsAt !== item.dmSubjectAt?.getTime() ||
    event.startsAt <= now ||
    !(await attendingMembers(db, event, [memberId])).has(memberId)
  )
    return null;
  const url = new URL('/schedule', webUrl);
  url.searchParams.set('event', event.id);
  url.searchParams.set('startsAt', event.startsAt.toISOString());
  return `Скоро начнётся «${event.name}» (<t:${Math.floor(+event.startsAt / 1000)}:R>).\n${url}`;
}
