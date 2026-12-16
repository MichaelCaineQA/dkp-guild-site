import { createHash } from 'node:crypto';
import type { DiscordDmRecipient, Prisma } from '@prisma/client';

export function discordDmConfig() {
  const {
    DISCORD_DM_ENABLED,
    DISCORD_DM_ALLOWED_IDS = 'all',
    DISCORD_BOT_TOKEN,
    DISCORD_GUILD_ID,
    WEB_URL,
  } = process.env;
  if (
    DISCORD_DM_ENABLED !== 'true' ||
    !DISCORD_BOT_TOKEN ||
    !DISCORD_GUILD_ID ||
    !/^\d+$/.test(DISCORD_GUILD_ID) ||
    !WEB_URL ||
    !URL.canParse(WEB_URL)
  )
    return null;

  const webUrl = new URL(WEB_URL);
  if (webUrl.protocol !== 'https:' || webUrl.username || webUrl.password) return null;
  // Keep the DM cache, preferences and outbox local even if a database is restored elsewhere.
  const scope = createHash('sha256')
    .update(JSON.stringify([webUrl.origin, DISCORD_GUILD_ID, DISCORD_BOT_TOKEN]))
    .digest('hex');
  const allowedIds = DISCORD_DM_ALLOWED_IDS.split(',').map((id) => id.trim());
  const allowedRecipients =
    DISCORD_DM_ALLOWED_IDS === 'all'
      ? null
      : new Set(allowedIds.every((id) => /^\d+$/.test(id)) ? allowedIds : []);
  return { scope, guildId: DISCORD_GUILD_ID, webUrl: webUrl.origin, allowedRecipients };
}

export type DiscordDmConfig = NonNullable<ReturnType<typeof discordDmConfig>>;

export function isDiscordDmAllowed(config: DiscordDmConfig, discordId: string) {
  return config.allowedRecipients === null || config.allowedRecipients.has(discordId);
}

export async function lockDiscordAccount(tx: Prisma.TransactionClient, memberId: string) {
  const [member] = await tx.$queryRaw<{ userId: string | null; blockedAt: Date | null }[]>`
    SELECT "userId", "blockedAt" FROM "Member" WHERE id = ${memberId} FOR NO KEY UPDATE
  `;
  if (!member?.userId || member.blockedAt) return null;

  const [user] = await tx.$queryRaw<{ discordId: string | null }[]>`
    SELECT "discordId" FROM "User" WHERE id = ${member.userId} FOR SHARE
  `;
  if (!user?.discordId || !/^\d+$/.test(user.discordId)) return null;
  return { userId: member.userId, discordId: user.discordId };
}

type LotDm =
  | { kind: 'DM_OUTBID'; auctionId: string; bidId: string }
  | { kind: 'DM_WON'; auctionId: string; winnerRevision: number };

export async function enqueueDiscordLotDm(
  tx: Prisma.TransactionClient,
  memberId: string,
  event: LotDm,
) {
  const config = discordDmConfig();
  if (!config) return;
  const member = await tx.member.findUnique({
    where: { id: memberId },
    select: { blockedAt: true, user: { select: { discordId: true } } },
  });
  const discordId = member?.user?.discordId;
  if (!discordId || member.blockedAt || !isDiscordDmAllowed(config, discordId)) return;
  const recipient = await tx.discordDmRecipient.findUnique({
    where: { memberId_scope_discordId: { memberId, scope: config.scope, discordId } },
  });
  const outbid = event.kind === 'DM_OUTBID';
  if (!recipient || recipient.blockedAt || !(outbid ? recipient.outbid : recipient.won)) return;

  const revision = event.kind === 'DM_OUTBID' ? event.bidId : event.winnerRevision;
  const id = `discord:${event.kind}:${recipient.id}:${event.auctionId}:${revision}`;
  await tx.discordNotification.upsert({
    where: { id },
    create: {
      id,
      guildId: config.guildId,
      dmRecipientId: recipient.id,
      kind: event.kind,
      content: '',
      subjectId: event.auctionId,
      dmPreferenceRevision: outbid ? recipient.outbidRevision : recipient.wonRevision,
      ...(event.kind === 'DM_OUTBID'
        ? { dmBidId: event.bidId }
        : { dmWinnerRevision: event.winnerRevision }),
    },
    update: {},
  });
}

export function cancelDiscordLotDms(
  tx: Prisma.TransactionClient,
  recipient: DiscordDmRecipient,
  kinds: ('DM_OUTBID' | 'DM_WON')[],
) {
  return tx.discordNotification.updateMany({
    where: { dmRecipientId: recipient.id, kind: { in: kinds }, status: 'PENDING' },
    data: { status: 'CANCELLED' },
  });
}

export async function cancelDiscordWinnerDm(
  tx: Prisma.TransactionClient,
  auctionId: string,
  winnerRevision: number,
) {
  const config = discordDmConfig();
  if (!config) return;
  await tx.discordNotification.updateMany({
    where: {
      guildId: config.guildId,
      dmRecipient: { scope: config.scope },
      kind: 'DM_WON',
      subjectId: auctionId,
      dmWinnerRevision: winnerRevision,
      status: 'PENDING',
    },
    data: { status: 'CANCELLED' },
  });
}
