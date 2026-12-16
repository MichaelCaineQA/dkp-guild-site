import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { DiscordDmRecipient, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import {
  cancelDiscordSubscriptionDms,
  discordDmConfig,
  dmPreferenceKeys,
  dmPreferences,
  isDiscordDmAllowed,
  lockDiscordAccount,
  type DiscordDmConfig,
} from './discord-dm-outbox';

const preferences = z
  .object({
    outbid: z.boolean(),
    won: z.boolean(),
    wish: z.boolean().optional(),
    lotEnding: z.boolean().optional(),
    eventReminder: z.boolean().optional(),
    reason: z.string().trim().min(1).max(300),
  })
  .strict();
type Owner = { memberId: string; userId: string };

function requireConfig() {
  const config = discordDmConfig();
  if (!config) throw new ServiceUnavailableException('Личные уведомления Discord пока недоступны');
  return config;
}

async function queueRequest(
  tx: Prisma.TransactionClient,
  config: DiscordDmConfig,
  recipient: DiscordDmRecipient,
  kind: 'DM_OPEN' | 'DM_TEST',
) {
  const pending = await tx.discordNotification.findFirst({
    where: { dmRecipientId: recipient.id, kind, status: 'PENDING' },
    select: { id: true },
  });
  if (pending) return pending;
  return tx.discordNotification.create({
    data: {
      id: randomUUID(),
      guildId: config.guildId,
      dmRecipientId: recipient.id,
      kind,
      content: '',
    },
    select: { id: true },
  });
}

@Injectable()
export class DiscordDmProfileService {
  constructor(private readonly db: PrismaService) {}

  async get(owner: Owner) {
    const config = discordDmConfig();
    const member = await this.db.member.findUnique({
      where: { id: owner.memberId },
      select: { userId: true, blockedAt: true, user: { select: { discordId: true } } },
    });
    if (!member || member.blockedAt || member.userId !== owner.userId) {
      throw new ForbiddenException('Требуется активный профиль');
    }

    const discordId = member.user?.discordId;
    const available =
      !!config && !!discordId && /^\d+$/.test(discordId) && isDiscordDmAllowed(config, discordId);
    const recipient = available
      ? await this.db.discordDmRecipient.findUnique({
          where: {
            memberId_scope_discordId: { memberId: owner.memberId, scope: config.scope, discordId },
          },
        })
      : null;
    const test = recipient
      ? await this.db.discordNotification.findFirst({
          where: { dmRecipientId: recipient.id, kind: 'DM_TEST' },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { status: true },
        })
      : null;
    return {
      available,
      outbid: recipient?.outbid ?? false,
      won: recipient?.won ?? false,
      wish: recipient?.wish ?? false,
      lotEnding: recipient?.lotEnding ?? false,
      eventReminder: recipient?.eventReminder ?? false,
      blocked: recipient?.blockedAt != null,
      delivered: recipient?.deliveredAt != null && recipient.blockedAt == null,
      testStatus: test?.status ?? null,
    };
  }

  async setPreferences(owner: Owner, body: unknown) {
    const parsed = preferences.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Проверьте подписки и причину изменения');
    const { reason, ...updates } = parsed.data;
    const config = requireConfig();
    return this.db.$transaction(async (tx) => {
      const recipient = await this.recipient(tx, owner, config);
      const changed = dmPreferenceKeys.filter(
        (key) => updates[key] !== undefined && updates[key] !== recipient[key],
      );
      if (!changed.length) return { ok: true };
      const data: Prisma.DiscordDmRecipientUpdateInput = {};
      for (const key of changed) {
        data[key] = updates[key];
        data[dmPreferences[key].revision] = { increment: 1 };
      }
      await tx.discordDmRecipient.update({
        where: { id: recipient.id },
        data,
      });
      const disabled = changed.filter((key) => updates[key] === false);
      if (disabled.length)
        await cancelDiscordSubscriptionDms(
          tx,
          recipient,
          disabled.map((key) => dmPreferences[key].kind),
        );
      if (
        dmPreferenceKeys.some((key) => updates[key] ?? recipient[key]) &&
        !recipient.channelId &&
        !recipient.blockedAt
      ) {
        await queueRequest(tx, config, recipient, 'DM_OPEN');
      }
      await tx.auditLog.create({
        data: {
          actorMemberId: owner.memberId,
          entityType: 'Member',
          entityId: owner.memberId,
          action: 'MEMBER_UPDATE',
          comment: `Discord — изменение личных подписок. ${reason.replace(/\d{5,}/g, '[скрыто]')}`,
        },
      });
      return { ok: true };
    });
  }

  async sendTest(owner: Owner) {
    const config = requireConfig();
    return this.db.$transaction(async (tx) =>
      queueRequest(tx, config, await this.recipient(tx, owner, config), 'DM_TEST'),
    );
  }

  private async recipient(tx: Prisma.TransactionClient, owner: Owner, config: DiscordDmConfig) {
    const account = await lockDiscordAccount(tx, owner.memberId);
    if (
      !account ||
      account.userId !== owner.userId ||
      !isDiscordDmAllowed(config, account.discordId)
    ) {
      throw new ForbiddenException('Требуется активный профиль со входом через Discord');
    }
    const key = { memberId: owner.memberId, scope: config.scope, discordId: account.discordId };
    return tx.discordDmRecipient.upsert({
      where: { memberId_scope_discordId: key },
      create: key,
      update: {},
    });
  }
}
