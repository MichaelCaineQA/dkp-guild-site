import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { DiscordDmRecipient, DiscordNotification, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { renderEventAnnouncement } from './render-event-announcement';
import { renderEventReminder } from './render-event-reminder';
import { renderAbsenceNotification } from './render-absence-notification';
import { LOT_NOTIFICATION_KINDS } from './lot-result-notifications';
import {
  cancelDiscordSubscriptionDms,
  dmPreferenceKeys,
  dmPreferences,
  discordDmConfig,
  isDiscordDmAllowed,
  lockDiscordAccount,
  type DiscordDmConfig,
} from './discord-dm-outbox';
import { openDiscordDm, sendDiscordMessage } from './discord-delivery-http';
import { renderDiscordDm } from './render-discord-dm';

@Injectable()
export class DiscordDeliveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DiscordDeliveryService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private readonly db: PrismaService) {}

  onModuleInit(): void {
    if (!process.env.DISCORD_BOT_TOKEN || !process.env.DISCORD_GUILD_ID) return;
    this.timer = setInterval(() => void this.run(), 5000);
    void this.run();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async run(at?: Date): Promise<void> {
    const token = process.env.DISCORD_BOT_TOKEN;
    const guildId = process.env.DISCORD_GUILD_ID;
    const now = at ?? new Date();
    if (this.running || !token || !guildId) return;
    const dm = discordDmConfig();
    this.running = true;
    try {
      await this.db.$transaction(
        async (tx) => {
          // A single database gate coordinates all workers, including global 429s.
          // The lock also prevents simultaneous sends of the same notification.
          const gate = await tx.$queryRaw<{ resumeAt: Date }[]>`
          SELECT "resumeAt" FROM "DiscordDeliveryGate" WHERE id = 1
          FOR UPDATE SKIP LOCKED`;
          if (!gate.length || gate[0].resumeAt.getTime() > now.getTime()) return;
          const item = await tx.discordNotification.findFirst({
            where: {
              guildId,
              status: 'PENDING',
              availableAt: { lte: now },
              OR: [{ dmRecipientId: null }, ...(dm ? [{ dmRecipient: { scope: dm.scope } }] : [])],
            },
            orderBy: [{ availableAt: 'asc' }, { createdAt: 'asc' }],
          });
          if (!item) return;

          let content = item.content;
          let channelId = item.channelId;
          let remaining: string[] = [];
          if (item.kind === 'EVENT_ANNOUNCEMENT' && channelId) {
            const rendered = await renderEventAnnouncement(tx, { ...item, channelId });
            remaining = rendered.remaining;
            if (!rendered.content) {
              await tx.discordNotification.update({
                where: { id: item.id },
                data: { eventIds: remaining, status: remaining.length ? 'PENDING' : 'CANCELLED' },
              });
              return;
            }
            content = rendered.content;
          }
          if (item.kind === 'EVENT_REMINDER') {
            const reminder = await renderEventReminder(tx, item, at);
            if (reminder.kind === 'cancel') {
              await tx.discordNotification.update({
                where: { id: item.id },
                data: { status: 'CANCELLED' },
              });
              return;
            }
            if (reminder.kind === 'defer') {
              await tx.discordNotification.update({
                where: { id: item.id },
                data: {
                  availableAt: reminder.until,
                  lastError: reminder.reason,
                },
              });
              return;
            }
            content = reminder.content;
            channelId = reminder.channelId;
          }
          if (item.kind === 'ABSENCE_CREATED') {
            const absence = await renderAbsenceNotification(tx, item);
            if (!absence) {
              await tx.discordNotification.update({
                where: { id: item.id },
                data: { status: 'CANCELLED' },
              });
              return;
            }
            content = absence.content;
            channelId = absence.channelId;
          }
          // Анонс нового лота (#390), итог торгов и факт передачи предмета (#388)
          // идут в канал лотов текущей настройки и ждут отправки предыдущего
          // сообщения лота.
          if ((LOT_NOTIFICATION_KINDS as readonly string[]).includes(item.kind)) {
            await tx.$queryRaw`SELECT key FROM "Setting" WHERE key = 'discord.channels' FOR SHARE`;
            const setting = await tx.setting.findUnique({ where: { key: 'discord.channels' } });
            const value = setting?.value;
            const channels =
              value &&
              typeof value === 'object' &&
              !Array.isArray(value) &&
              value.guildId === item.guildId
                ? value.channels
                : null;
            const currentChannel =
              channels && typeof channels === 'object' && !Array.isArray(channels)
                ? channels.lots
                : null;
            if (typeof currentChannel !== 'string' || !/^\d+$/.test(currentChannel)) {
              await tx.discordNotification.update({
                where: { id: item.id },
                data: { status: 'CANCELLED' },
              });
              return;
            }
            channelId = currentChannel;
            if (item.predecessorId) {
              const previous = await tx.discordNotification.findUnique({
                where: { id: item.predecessorId },
                select: { status: true, availableAt: true },
              });
              if (previous?.status === 'PENDING') {
                await tx.discordNotification.update({
                  where: { id: item.id },
                  data: {
                    availableAt: new Date(
                      Math.max(now.getTime() + 5000, previous.availableAt.getTime()),
                    ),
                  },
                });
                return;
              }
            }
          }

          const outcome =
            item.dmRecipientId && dm
              ? await this.deliverDm(tx, item, dm, token, at)
              : channelId && !item.dmRecipientId
                ? await sendDiscordMessage(
                    token,
                    channelId,
                    content,
                    item.kind === 'EVENT_ANNOUNCEMENT'
                      ? `${item.id}:${item.deliveryPart}`
                      : item.id,
                    false,
                  )
                : null;
          if (!outcome) {
            await tx.discordNotification.update({
              where: { id: item.id },
              data: { status: 'CANCELLED' },
            });
            return;
          }
          if ('deferUntil' in outcome) {
            await tx.discordNotification.update({
              where: { id: item.id },
              data: { availableAt: outcome.deferUntil, lastError: 'DM_NOT_DUE' },
            });
            return;
          }

          const attempts = item.attempts + 1;
          const status =
            item.dmRecipientId && outcome.status === 'PENDING' && attempts >= 5
              ? 'FAILED'
              : outcome.status;
          const delayMs = Math.max(outcome.retryAfter ?? 0, 1000 * 2 ** Math.min(attempts, 8));
          if (outcome.retryAfter) {
            await tx.discordDeliveryGate.update({
              where: { id: 1 },
              data: { resumeAt: new Date((at ?? new Date()).getTime() + delayMs) },
            });
          }
          await tx.discordNotification.update({
            where: { id: item.id },
            data: {
              status: status === 'SENT' && remaining.length ? 'PENDING' : status,
              ...(item.dmRecipientId ? {} : { channelId }),
              attempts: status === 'SENT' && remaining.length ? 0 : attempts,
              lastError: outcome.error ?? null,
              availableAt: new Date(
                (at ?? new Date()).getTime() +
                  (status === 'SENT' && remaining.length ? 5000 : delayMs),
              ),
              sentAt: status === 'SENT' && !remaining.length ? (at ?? new Date()) : null,
              ...(status === 'SENT' && item.kind === 'EVENT_ANNOUNCEMENT'
                ? { eventIds: remaining, deliveryPart: item.deliveryPart + 1 }
                : {}),
            },
          });
        },
        { timeout: 30000 },
      );
    } catch {
      this.logger.error('Ошибка обработки очереди Discord');
    } finally {
      this.running = false;
    }
  }

  private async deliverDm(
    tx: Prisma.TransactionClient,
    item: DiscordNotification,
    config: DiscordDmConfig,
    token: string,
    at?: Date,
  ) {
    if (!item.dmRecipientId) return null;
    const queued = await tx.discordDmRecipient.findUnique({ where: { id: item.dmRecipientId } });
    if (!queued) return null;
    // Serialize with the profile changes and re-read consent after taking the lock.
    const account = await lockDiscordAccount(tx, queued.memberId);
    if (
      !account ||
      queued.discordId !== account.discordId ||
      !isDiscordDmAllowed(config, account.discordId)
    ) {
      return null;
    }
    const recipient = await tx.discordDmRecipient.findUnique({ where: { id: queued.id } });
    if (!recipient || recipient.scope !== config.scope) return null;
    const current = await tx.discordNotification.findUnique({
      where: { id: item.id },
      select: { status: true },
    });
    if (current?.status !== 'PENDING') return null;

    let content = await renderDiscordDm(tx, item, recipient, config.webUrl, at ?? new Date());
    if (content === null) return null;
    if (content instanceof Date) return { deferUntil: content };
    let channelId = recipient.channelId;
    if (!channelId) {
      const opened = await openDiscordDm(token, recipient.discordId);
      if ('outcome' in opened) {
        if (opened.outcome.error === 'DM_BLOCKED') await this.blockDm(tx, recipient, at);
        return opened.outcome;
      }
      channelId = opened.channelId;
      await tx.discordDmRecipient.update({ where: { id: recipient.id }, data: { channelId } });
      if (item.kind !== 'DM_OPEN' && item.kind !== 'DM_TEST') {
        content = await renderDiscordDm(tx, item, recipient, config.webUrl, at ?? new Date());
        if (content === null) return null;
        if (content instanceof Date) return { deferUntil: content };
      }
    }
    if (item.kind === 'DM_OPEN') return { status: 'SENT' as const };

    const outcome = await sendDiscordMessage(token, channelId, content, item.id, true);
    if (outcome.error === 'DM_BLOCKED') {
      await this.blockDm(tx, recipient, at);
    } else if (outcome.error === 'DM_CHANNEL_NOT_FOUND') {
      await tx.discordDmRecipient.update({
        where: { id: recipient.id },
        data: { channelId: null },
      });
    } else if (outcome.status === 'SENT') {
      await tx.discordDmRecipient.update({
        where: { id: recipient.id },
        data: { blockedAt: null, deliveredAt: at ?? new Date() },
      });
    }
    return outcome;
  }

  private async blockDm(tx: Prisma.TransactionClient, recipient: DiscordDmRecipient, at?: Date) {
    await tx.discordDmRecipient.update({
      where: { id: recipient.id },
      data: {
        blockedAt: at ?? new Date(),
        outbidRevision: { increment: 1 },
        wonRevision: { increment: 1 },
      },
    });
    await cancelDiscordSubscriptionDms(
      tx,
      recipient,
      dmPreferenceKeys.map((key) => dmPreferences[key].kind),
    );
  }
}
