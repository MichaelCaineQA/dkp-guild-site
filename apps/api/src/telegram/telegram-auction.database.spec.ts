import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuctionCloseService, type CloseDb } from '../auction-close/auction-close.service';
import { AuctionManageService, type ManageDb } from '../auction-manage/auction-manage.service';
import { BidsService, type BidsDb } from '../bids/bids.service';
import { TelegramDeliveryService } from './telegram-delivery.service';

const url = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
suite('Telegram auction notifications on PostgreSQL', () => {
  let db: PrismaClient;
  let bids: BidsService;
  let closer: AuctionCloseService;
  let manage: AuctionManageService;
  let delivery: TelegramDeliveryService;
  let fetchSpy: jest.SpyInstance;
  let itemId: string;
  let memberIds: string[] = [];
  const lotIds: string[] = [];
  const dropIds: string[] = [];
  const oldEnv = {
    TELEGRAM_ENABLED: process.env.TELEGRAM_ENABLED,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_BOT_USERNAME: process.env.TELEGRAM_BOT_USERNAME,
    TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
    WEB_URL: process.env.WEB_URL,
    DISCORD_BOT_TOKEN: process.env.DISCORD_BOT_TOKEN,
    DISCORD_GUILD_ID: process.env.DISCORD_GUILD_ID,
  };
  const botId = '987654321';
  const actor = { memberId: null, isAdmin: true, rank: 'ADMIN' as const };

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.pathname.endsWith('_test'))
      throw new Error('Только локальная *_test');
    db = new PrismaClient({ datasourceUrl: url });
    process.env.TELEGRAM_ENABLED = 'true';
    process.env.TELEGRAM_BOT_TOKEN = `${botId}:dummy-telegram-token`;
    process.env.TELEGRAM_BOT_USERNAME = 'dkp_test_bot';
    process.env.TELEGRAM_WEBHOOK_SECRET = 'telegram-test-secret-0123456789-abcdefgh';
    process.env.WEB_URL = 'https://guild.example.test';
    process.env.DISCORD_BOT_TOKEN = '';
    process.env.DISCORD_GUILD_ID = '';
    const suffix = randomUUID().slice(0, 10);
    memberIds = await Promise.all(
      ['alpha', 'bravo', 'charlie'].map(
        async (name) => (await db.member.create({ data: { nickname: `tg-${name}-${suffix}` } })).id,
      ),
    );
    itemId = (
      await db.item.create({
        data: { name: `tg-lot-${suffix}`, targetRoles: ['ALL'], defaultStartPrice: 100 },
      })
    ).id;
    for (let index = 0; index < memberIds.length; index += 1) {
      await db.dkpEntry.create({
        data: { memberId: memberIds[index], type: 'MANUAL_EARN', amount: 1000, comment: 'тест' },
      });
      await db.telegramLink.create({
        data: {
          memberId: memberIds[index],
          botId,
          chatId: String(8000 + index),
          userId: String(9000 + index),
          outbid: true,
          won: true,
        },
      });
    }
    bids = new BidsService(db as unknown as BidsDb);
    closer = new AuctionCloseService(db as unknown as CloseDb, undefined, 0);
    manage = new AuctionManageService(db as unknown as ManageDb);
    delivery = new TelegramDeliveryService(db as unknown as PrismaService);
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });

  afterAll(async () => {
    fetchSpy?.mockRestore();
    await db?.telegramNotification.deleteMany({ where: { auctionId: { in: lotIds } } });
    await db?.telegramDeliveryGate.deleteMany({ where: { botId } });
    await db?.auditLog.deleteMany({ where: { entityId: { in: lotIds } } });
    await db?.dkpEntry.deleteMany({ where: { auctionId: { in: lotIds } } });
    await db?.bid.deleteMany({ where: { auctionId: { in: lotIds } } });
    await db?.lootAward.deleteMany({ where: { auctionId: { in: lotIds } } });
    await db?.auction.deleteMany({ where: { id: { in: lotIds } } });
    await db?.lootDrop.deleteMany({ where: { id: { in: dropIds } } });
    if (itemId) await db?.item.deleteMany({ where: { id: itemId } });
    if (memberIds.length) {
      await db?.dkpEntry.deleteMany({ where: { memberId: { in: memberIds } } });
      await db?.member.deleteMany({ where: { id: { in: memberIds } } });
    }
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await db?.$disconnect();
  });

  async function lot(endsAt = new Date(Date.now() + 60_000)) {
    const drop = await db.lootDrop.create({ data: { itemId } });
    dropIds.push(drop.id);
    const auction = await db.auction.create({
      data: {
        lootDropId: drop.id,
        startPrice: 100,
        step: 10,
        durationSec: 3600,
        timerFromFirstBid: false,
        markupPct: 0,
        targetRoles: ['ALL'],
        endsAt,
      },
    });
    lotIds.push(auction.id);
    return auction;
  }

  async function deliverPending(count: number) {
    const at = new Date(Date.now() + 30_000);
    for (let index = 0; index < count; index += 1) {
      await delivery.run(new Date(at.getTime() + index * 5000));
    }
  }

  it('queues actual lead changes and the current winner result transactionally', async () => {
    const [alpha, bravo, charlie] = memberIds;
    const biddingLot = await lot();
    await bids.place(biddingLot.id, { amount: 100 }, { memberId: alpha, isAdmin: false });
    await bids.place(biddingLot.id, { amount: 110 }, { memberId: alpha, isAdmin: false });
    await bids.place(biddingLot.id, { amount: 120 }, { memberId: bravo, isAdmin: false });
    await bids.place(biddingLot.id, { amount: 130 }, { memberId: charlie, isAdmin: false });
    await bids.place(biddingLot.id, { amount: 140 }, { memberId: alpha, isAdmin: false });

    const outbidRows = await db.telegramNotification.findMany({
      where: { auctionId: biddingLot.id, kind: 'OUTBID' },
      orderBy: { createdAt: 'asc' },
    });
    expect(outbidRows).toHaveLength(3);
    expect(outbidRows.map((row) => row.memberId)).toEqual(
      expect.arrayContaining([alpha, bravo, charlie]),
    );
    await deliverPending(3);
    const outbidStatuses = await db.telegramNotification.findMany({
      where: { auctionId: biddingLot.id, kind: 'OUTBID' },
      orderBy: { createdAt: 'asc' },
    });
    const statusByMember = Object.fromEntries(
      outbidStatuses.map((row) => [row.memberId, row.status]),
    );
    expect(statusByMember).toEqual({ [alpha]: 'CANCELLED', [bravo]: 'SENT', [charlie]: 'SENT' });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const outbidTexts = fetchSpy.mock.calls.map((call) => JSON.parse(call[1].body as string).text);
    expect(outbidTexts.join('\n')).toContain('Вашу ставку');

    const winningLot = await lot();
    await bids.place(winningLot.id, { amount: 100 }, { memberId: bravo, isAdmin: false });
    const topBid = await bids.place(
      winningLot.id,
      { amount: 110 },
      { memberId: alpha, isAdmin: false },
    );
    await db.auction.update({
      where: { id: winningLot.id },
      data: { endsAt: new Date(Date.now() - 1000) },
    });
    await closer.closeExpiredLot(winningLot.id);
    expect(
      await db.telegramNotification.count({
        where: { auctionId: winningLot.id, kind: 'WON', memberId: alpha, status: 'PENDING' },
      }),
    ).toBe(1);

    await manage.assignWinner(
      winningLot.id,
      {
        requestId: randomUUID(),
        winnerId: bravo,
        price: topBid.bid.amount,
        comment: 'Исправляю победителя',
      },
      actor,
    );
    const firstWinnerMessage = await db.telegramNotification.findFirstOrThrow({
      where: { auctionId: winningLot.id, kind: 'WON', memberId: alpha },
    });
    expect(firstWinnerMessage.status).toBe('CANCELLED');
    const currentWinnerMessage = await db.telegramNotification.findFirstOrThrow({
      where: { auctionId: winningLot.id, kind: 'WON', memberId: bravo, status: 'PENDING' },
    });

    await manage.assignWinner(
      winningLot.id,
      { requestId: randomUUID(), winnerId: bravo, price: 90, comment: 'Скорректировал цену' },
      actor,
    );
    expect(
      await db.telegramNotification.findUniqueOrThrow({ where: { id: currentWinnerMessage.id } }),
    ).toMatchObject({ status: 'PENDING', winnerRevision: 1 });

    fetchSpy.mockClear();
    await deliverPending(2);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(fetchSpy.mock.calls[0][1].body as string);
    expect(payload.text).toContain('Вы выиграли лот');
    expect(payload.text).toContain('90 ДКП');
    expect(payload.reply_markup.inline_keyboard[0][0].url).toBe(
      `https://guild.example.test/auction?lot=${winningLot.id}`,
    );
  });
});
