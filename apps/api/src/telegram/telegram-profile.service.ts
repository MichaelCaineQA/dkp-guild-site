import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { confirmationCode, telegramConfig, tokenHash, verifySecret } from './telegram-config';

const LINK_TTL = 10 * 60_000;
const MAX_FAILURES = 5;
const reason = z.string().trim().min(1).max(300);
const confirmBody = z.object({ code: z.string().regex(/^\d{6}$/), reason });
const preferencesBody = z.object({ outbid: z.boolean(), won: z.boolean(), reason });
const unlinkBody = z.object({ reason });
const webhookBody = z.object({
  message: z.object({
    chat: z.object({ id: z.number().safe().positive(), type: z.literal('private') }),
    from: z.object({ id: z.number().safe().positive(), is_bot: z.literal(false) }),
    text: z.string(),
  }),
});

export async function lockTelegramMember(tx: Prisma.TransactionClient, memberId: string) {
  const [member] = await tx.$queryRaw<{ blockedAt: Date | null }[]>`
    SELECT "blockedAt" FROM "Member" WHERE id = ${memberId} FOR NO KEY UPDATE
  `;
  return member?.blockedAt === null;
}

function requireConfig() {
  const config = telegramConfig();
  if (!config) throw new ServiceUnavailableException('Уведомления Telegram пока недоступны');
  return config;
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new BadRequestException('Проверьте заполнение полей Telegram');
  return result.data;
}

async function audit(
  tx: Prisma.TransactionClient,
  memberId: string,
  action: string,
  reason: string,
) {
  // Free-form comments must not retain chat IDs, link tokens or verification codes.
  const comment = reason.replace(/\b[\w-]{25,}\b|\d{5,}/g, '[скрыто]');
  await tx.auditLog.create({
    data: {
      actorMemberId: memberId,
      action: 'MEMBER_UPDATE',
      entityType: 'Member',
      entityId: memberId,
      comment: `Telegram — ${action}. ${comment}`,
    },
  });
}

@Injectable()
export class TelegramProfileService {
  constructor(private readonly db: PrismaService) {}

  async get(memberId: string) {
    const config = telegramConfig();
    const [link, challenge] = config
      ? await Promise.all([
          this.db.telegramLink.findUnique({ where: { memberId } }),
          this.db.telegramChallenge.findUnique({ where: { memberId } }),
        ])
      : [null, null];
    const currentLink = link?.botId === config?.botId ? link : null;
    const pending =
      challenge?.botId === config?.botId && challenge && challenge.expiresAt > new Date()
        ? challenge
        : null;
    const test = currentLink
      ? await this.db.telegramNotification.findFirst({
          where: { targetId: currentLink.id, kind: 'TEST' },
          orderBy: { createdAt: 'desc' },
          select: { status: true },
        })
      : null;
    return {
      available: config !== null,
      status: currentLink
        ? currentLink.blockedAt
          ? 'BLOCKED'
          : 'CONNECTED'
        : pending?.chatId
          ? 'CONFIRMATION_PENDING'
          : pending
            ? 'LINK_PENDING'
            : 'DISCONNECTED',
      outbid: currentLink?.outbid ?? false,
      won: currentLink?.won ?? false,
      botUrl: config?.botUrl ?? null,
      testStatus: test?.status ?? null,
    };
  }

  async issueLink(memberId: string) {
    const config = requireConfig();
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + LINK_TTL);
    await this.withMember(memberId, async (tx) => {
      const connected = await tx.telegramLink.findUnique({ where: { memberId } });
      if (connected?.botId === config.botId) throw new ConflictException('Telegram уже подключён');
      // A new challenge has its own ID so queued codes for the old link cannot be used.
      await tx.telegramChallenge.deleteMany({ where: { memberId } });
      await tx.telegramChallenge.create({
        data: { memberId, botId: config.botId, tokenHash: tokenHash(token), expiresAt },
      });
    });
    return { url: `${config.botUrl}?start=${token}`, expiresAt: expiresAt.toISOString() };
  }

  async receive(secret: string | undefined, body: unknown) {
    const config = telegramConfig();
    if (!config || !verifySecret(secret, config.secret)) {
      throw new ForbiddenException('Вебхук Telegram недоступен');
    }
    const update = webhookBody.safeParse(body);
    if (!update.success) return { ok: true };
    const { chat, from, text } = update.data.message;
    const match = /^\/start ([A-Za-z0-9_-]{43})$/.exec(text.trim());
    if (!match || from.id !== chat.id) return { ok: true };

    const hash = tokenHash(match[1]);
    const recipient = await this.db.telegramChallenge.findUnique({
      where: { tokenHash: hash },
      select: { memberId: true },
    });
    if (!recipient) return { ok: true };

    await this.db.$transaction(async (tx) => {
      if (!(await lockTelegramMember(tx, recipient.memberId))) return;
      const challenge = await tx.telegramChallenge.findUnique({ where: { tokenHash: hash } });
      if (
        !challenge ||
        challenge.botId !== config.botId ||
        challenge.expiresAt <= new Date() ||
        challenge.chatId
      )
        return;
      await tx.telegramChallenge.update({
        where: { id: challenge.id },
        data: { chatId: String(chat.id), userId: String(from.id) },
      });
      const now = new Date();
      await tx.telegramNotification.create({
        data: {
          id: `confirm:${challenge.id}`,
          botId: config.botId,
          memberId: challenge.memberId,
          targetId: challenge.id,
          kind: 'CONFIRM',
          createdAt: now,
          availableAt: now,
        },
      });
    });
    return { ok: true };
  }

  async confirm(memberId: string, body: unknown) {
    const config = requireConfig();
    const input = parse(confirmBody, body);
    let confirmed: boolean;
    try {
      confirmed = await this.withMember(memberId, async (tx) => {
        const challenge = await tx.telegramChallenge.findUnique({ where: { memberId } });
        if (
          !challenge?.chatId ||
          !challenge.userId ||
          challenge.botId !== config.botId ||
          challenge.expiresAt <= new Date() ||
          challenge.failures >= MAX_FAILURES
        )
          throw new ConflictException('Запрос устарел. Создайте новую ссылку.');
        if (!verifySecret(input.code, confirmationCode(config.secret, challenge.id))) {
          const failures = challenge.failures + 1;
          await tx.telegramChallenge.update({
            where: { id: challenge.id },
            data: { failures, ...(failures >= MAX_FAILURES ? { expiresAt: new Date() } : {}) },
          });
          return false;
        }
        await tx.telegramLink.deleteMany({ where: { memberId, botId: { not: config.botId } } });
        await tx.telegramLink.create({
          data: {
            memberId,
            botId: config.botId,
            chatId: challenge.chatId,
            userId: challenge.userId,
          },
        });
        await tx.telegramChallenge.delete({ where: { id: challenge.id } });
        await audit(tx, memberId, 'подключение', input.reason);
        return true;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Этот Telegram уже подключён к игровому профилю');
      }
      throw error;
    }
    if (!confirmed) throw new BadRequestException('Неверный код подтверждения');
    return { ok: true };
  }

  async unlink(memberId: string, body: unknown) {
    const input = parse(unlinkBody, body);
    await this.withMember(memberId, async (tx) => {
      const link = await tx.telegramLink.deleteMany({ where: { memberId } });
      const challenge = await tx.telegramChallenge.deleteMany({ where: { memberId } });
      await tx.telegramNotification.updateMany({
        where: { memberId, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      if (link.count || challenge.count) await audit(tx, memberId, 'отключение', input.reason);
    });
    return { ok: true };
  }

  async setPreferences(memberId: string, body: unknown) {
    const { outbid, won, reason } = parse(preferencesBody, body);
    const { botId } = requireConfig();
    await this.withMember(memberId, async (tx) => {
      const link = await this.getLink(tx, memberId, botId);
      if (link.outbid === outbid && link.won === won) return;
      await tx.telegramLink.update({ where: { id: link.id }, data: { outbid, won } });
      await tx.telegramNotification.updateMany({
        where: {
          targetId: link.id,
          status: 'PENDING',
          kind: {
            in: [...(!outbid ? ['OUTBID' as const] : []), ...(!won ? ['WON' as const] : [])],
          },
        },
        data: { status: 'CANCELLED' },
      });
      await audit(tx, memberId, 'изменение подписок', reason);
    });
    return { ok: true };
  }

  async sendTest(memberId: string) {
    const { botId } = requireConfig();
    return this.withMember(memberId, async (tx) => {
      const link = await this.getLink(tx, memberId, botId);
      const now = new Date();
      const recent = await tx.telegramNotification.findFirst({
        where: {
          targetId: link.id,
          kind: 'TEST',
          OR: [{ status: 'PENDING' }, { createdAt: { gt: new Date(now.getTime() - 10_000) } }],
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (recent) return recent;
      return tx.telegramNotification.create({
        data: {
          id: randomUUID(),
          botId,
          memberId,
          targetId: link.id,
          kind: 'TEST',
          createdAt: now,
          availableAt: now,
        },
        select: { id: true },
      });
    });
  }

  private withMember<T>(memberId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.db.$transaction(async (tx) => {
      if (!(await lockTelegramMember(tx, memberId)))
        throw new ForbiddenException('Требуется активный профиль');
      return work(tx);
    });
  }

  private async getLink(tx: Prisma.TransactionClient, memberId: string, botId: string) {
    const link = await tx.telegramLink.findUnique({ where: { memberId } });
    if (!link || link.botId !== botId) throw new ConflictException('Сначала подключите Telegram');
    return link;
  }
}
