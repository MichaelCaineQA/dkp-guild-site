import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ForbiddenException, ConflictException, BadRequestException } from '@nestjs/common';
import { TelegramDeliveryService } from './telegram-delivery.service';
import { TelegramProfileService } from './telegram-profile.service';
import { tokenHash } from './telegram-config';
import type { PrismaService } from '../prisma/prisma.service';

const url = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
suite('Telegram profile и delivery в PostgreSQL', () => {
  let db: PrismaClient;
  let memberId: string;
  let otherMemberId: string;
  let profile: TelegramProfileService;
  let delivery: TelegramDeliveryService;
  let fetchMock: jest.SpyInstance;
  const savedEnv = {
    TELEGRAM_ENABLED: process.env.TELEGRAM_ENABLED,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_BOT_USERNAME: process.env.TELEGRAM_BOT_USERNAME,
    TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
    WEB_URL: process.env.WEB_URL,
  };
  const botId = String(Date.now());
  const secret = 'telegram-test-secret-0123456789-abcdefgh';
  const okResponse = () =>
    ({ ok: true, status: 200, json: async () => ({ ok: true }) }) as Response;

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.pathname.endsWith('_test'))
      throw new Error('Только локальная *_test');
    process.env.TELEGRAM_ENABLED = 'true';
    process.env.TELEGRAM_BOT_TOKEN = `${botId}:dummy-telegram-token`;
    process.env.TELEGRAM_BOT_USERNAME = 'dkp_test_bot';
    process.env.TELEGRAM_WEBHOOK_SECRET = secret;
    process.env.WEB_URL = 'https://guild.example.test';
    db = new PrismaClient({ datasourceUrl: url });
    memberId = (await db.member.create({ data: { nickname: `tg-${randomUUID()}` } })).id;
    otherMemberId = (await db.member.create({ data: { nickname: `tg-${randomUUID()}` } })).id;
    profile = new TelegramProfileService(db as unknown as PrismaService);
    delivery = new TelegramDeliveryService(db as unknown as PrismaService);
    fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(okResponse());
  });

  afterAll(async () => {
    fetchMock?.mockRestore();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (!db) return;
    const memberIds = [memberId, otherMemberId].filter(Boolean);
    await db.auditLog.deleteMany({ where: { entityId: { in: memberIds } } });
    await db.member.deleteMany({ where: { id: { in: memberIds } } });
    await db.telegramDeliveryGate.deleteMany({ where: { botId } });
    await db.$disconnect();
  });

  it('hashes one-time links, confirms the delivered code, enforces uniqueness, and safely tests/revokes a link', async () => {
    const issued = await profile.issueLink(memberId);
    const token = new URL(issued.url).searchParams.get('start')!;
    const challenge = await db.telegramChallenge.findUnique({ where: { memberId } });
    expect(challenge?.tokenHash).toBe(tokenHash(token));
    expect(challenge?.tokenHash).not.toContain(token);
    expect(issued.expiresAt).toBe(new Date(challenge!.expiresAt).toISOString());
    expect(new Date(issued.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(await profile.get(memberId)).not.toHaveProperty('confirmationCode');

    await expect(profile.receive('wrong-secret', {})).rejects.toBeInstanceOf(ForbiddenException);
    await profile.receive(secret, {
      message: {
        chat: { id: 7001, type: 'group' },
        from: { id: 7001, is_bot: false },
        text: `/start ${token}`,
      },
    });
    expect((await db.telegramChallenge.findUnique({ where: { memberId } }))?.chatId).toBeNull();
    await profile.receive(secret, {
      message: {
        chat: { id: 7001, type: 'private' },
        from: { id: 7001, is_bot: false },
        text: `/start ${token}`,
      },
    });
    await profile.receive(secret, {
      message: {
        chat: { id: 7001, type: 'private' },
        from: { id: 7001, is_bot: false },
        text: `/start ${token}`,
      },
    });
    expect(
      await db.telegramNotification.count({
        where: { memberId, kind: 'CONFIRM', status: 'PENDING' },
      }),
    ).toBe(1);
    await delivery.run();
    const sentConfirmation = JSON.parse(fetchMock.mock.calls.at(-1)![1]!.body as string)
      .text as string;
    const code = sentConfirmation.match(/(\d{6})/)![1];
    expect(sentConfirmation).toContain('Код подтверждения');
    await expect(
      profile.confirm(memberId, {
        code: code === '000000' ? '000001' : '000000',
        reason: 'Проверка кода',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await profile.confirm(memberId, { code, reason: 'Привязал Telegram' });
    expect(
      await db.telegramLink.findUnique({
        where: { memberId },
        select: { outbid: true, won: true },
      }),
    ).toEqual({ outbid: false, won: false });
    const preferenceIndependentTest = await profile.sendTest(memberId);
    await delivery.run();
    expect(
      (await db.telegramNotification.findUnique({ where: { id: preferenceIndependentTest.id } }))
        ?.status,
    ).toBe('SENT');
    await db.telegramNotification.update({
      where: { id: preferenceIndependentTest.id },
      data: { createdAt: new Date(Date.now() - 20_000) },
    });

    const otherLink = await profile.issueLink(otherMemberId);
    const otherToken = new URL(otherLink.url).searchParams.get('start')!;
    await profile.receive(secret, {
      message: {
        chat: { id: 7001, type: 'private' },
        from: { id: 7001, is_bot: false },
        text: `/start ${otherToken}`,
      },
    });
    await delivery.run();
    const otherMessage = JSON.parse(fetchMock.mock.calls.at(-1)![1]!.body as string).text as string;
    const otherCode = otherMessage.match(/(\d{6})/)![1];
    await expect(
      profile.confirm(otherMemberId, { code: otherCode, reason: 'Проверка уникальности' }),
    ).rejects.toBeInstanceOf(ConflictException);

    await profile.setPreferences(memberId, {
      outbid: true,
      won: true,
      reason: 'Включил уведомления',
    });
    await profile.sendTest(memberId);
    await delivery.run();
    expect(
      (
        await db.telegramNotification.findFirst({
          where: { memberId, kind: 'TEST' },
          orderBy: { createdAt: 'desc' },
        })
      )?.status,
    ).toBe('SENT');
    await db.telegramNotification.updateMany({
      where: { memberId, kind: 'TEST' },
      data: { createdAt: new Date(Date.now() - 20_000) },
    });
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({ ok: false, error_code: 403 }),
    } as Response);
    const failedTest = await profile.sendTest(memberId);
    await delivery.run();
    expect(
      (await db.telegramNotification.findUnique({ where: { id: failedTest.id } }))?.status,
    ).toBe('FAILED');
    expect((await db.telegramLink.findUnique({ where: { memberId } }))?.blockedAt).not.toBeNull();
    await db.telegramNotification.update({
      where: { id: failedTest.id },
      data: { createdAt: new Date(Date.now() - 20_000) },
    });
    const recoveryTest = await profile.sendTest(memberId);
    await delivery.run();
    expect(
      (await db.telegramNotification.findUnique({ where: { id: recoveryTest.id } }))?.status,
    ).toBe('SENT');
    expect((await db.telegramLink.findUnique({ where: { memberId } }))?.blockedAt).toBeNull();
    await db.telegramNotification.update({
      where: { id: recoveryTest.id },
      data: { createdAt: new Date(Date.now() - 20_000) },
    });

    const pending = await profile.sendTest(memberId);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: async () => ({ ok: false, error_code: 429, parameters: { retry_after: 90 } }),
    } as Response);
    const now = new Date();
    const calls = fetchMock.mock.calls.length;
    await Promise.all([
      delivery.run(now),
      new TelegramDeliveryService(db as unknown as PrismaService).run(now),
    ]);
    expect(fetchMock.mock.calls.length).toBe(calls + 1);
    const deferred = await db.telegramNotification.findUniqueOrThrow({ where: { id: pending.id } });
    expect(deferred.status).toBe('PENDING');
    expect(deferred.attempts).toBe(1);
    expect(deferred.availableAt.getTime()).toBe(now.getTime() + 90_000);
    await delivery.run(new Date(now.getTime() + 89_000));
    expect(fetchMock.mock.calls.length).toBe(calls + 1);
    await profile.unlink(memberId, { reason: 'Отключил Telegram' });
    expect((await db.telegramNotification.findUnique({ where: { id: pending.id } }))?.status).toBe(
      'CANCELLED',
    );
    expect(await db.telegramLink.findUnique({ where: { memberId } })).toBeNull();
  });
});
