import { randomInt, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DiscordDeliveryService } from './discord-delivery.service';
import { DiscordDmProfileService } from './discord-dm-profile.service';
import { enqueueDiscordLotDm } from './discord-dm-outbox';
import { enqueueDiscordNotification } from './discord-outbox';

const url = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Личные сообщения Discord через общую очередь', () => {
  const env = {
    DISCORD_BOT_TOKEN: 'test-dm-token',
    DISCORD_GUILD_ID: '90449',
    DISCORD_DM_ENABLED: 'true',
    WEB_URL: 'https://stage.example.test',
  };
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  let db: PrismaClient;
  let delivery: DiscordDeliveryService;
  let profile: DiscordDmProfileService;
  let fetchSpy: jest.SpyInstance;
  let owner: { memberId: string; userId: string };
  let discordId: string;
  let auctionId: string;
  let channelMessageId: string;
  let itemId: string;
  let rivalId: string;

  beforeAll(() => {
    const parsed = new URL(url!);
    if (
      !['localhost', '127.0.0.1'].includes(parsed.hostname) ||
      !parsed.pathname.endsWith('_test')
    ) {
      throw new Error('Only a local test database is allowed');
    }
    db = new PrismaClient({ datasourceUrl: url });
    const prisma = db as unknown as PrismaService;
    delivery = new DiscordDeliveryService(prisma);
    profile = new DiscordDmProfileService(prisma);
  });

  beforeEach(async () => {
    Object.assign(process.env, env);
    fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('Unexpected Discord request'));
    channelMessageId = randomUUID();
    discordId = `87890449${randomInt(100_000_000, 999_999_999)}`;
    const user = await db.user.create({
      data: { discordId, username: 'discord-dm-test', member: { create: { nickname: discordId } } },
      include: { member: true },
    });
    owner = { memberId: user.member!.id, userId: user.id };
    const rival = await db.member.create({ data: { nickname: `dm-rival-${discordId}` } });
    rivalId = rival.id;
    const item = await db.item.create({ data: { name: randomUUID() } });
    itemId = item.id;
    const lot = await db.auction.create({
      data: {
        durationSec: 86400,
        timerFromFirstBid: false,
        endsAt: new Date(Date.now() + 86400_000),
        lootDrop: { create: { itemId } },
      },
    });
    auctionId = lot.id;
    await resetGate();
  });

  afterEach(async () => {
    fetchSpy.mockRestore();
    await db.discordNotification.deleteMany({ where: { id: channelMessageId } });
    await db.auditLog.deleteMany({ where: { actorMemberId: owner.memberId } });
    await db.bid.deleteMany({ where: { auctionId } });
    await db.lootAward.deleteMany({ where: { auctionId } });
    await db.auction.delete({ where: { id: auctionId } });
    await db.lootDrop.deleteMany({ where: { itemId } });
    await db.item.delete({ where: { id: itemId } });
    await db.member.delete({ where: { id: owner.memberId } });
    await db.member.delete({ where: { id: rivalId } });
    await db.user.delete({ where: { id: owner.userId } });
    await resetGate();
  });

  afterAll(async () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await db.$disconnect();
  });

  function dmChannel(recipient = discordId) {
    return Response.json({ id: '550449', type: 1, recipients: [{ id: recipient }] });
  }

  function resetGate() {
    return db.discordDeliveryGate.update({ where: { id: 1 }, data: { resumeAt: new Date(0) } });
  }

  function setPreferences(outbid: boolean, won: boolean) {
    return profile.setPreferences(owner, { outbid, won, reason: 'Настройка уведомлений' });
  }

  function enqueueWin(winnerRevision: number) {
    return db.$transaction((tx) =>
      enqueueDiscordLotDm(tx, owner.memberId, { kind: 'DM_WON', auctionId, winnerRevision }),
    );
  }

  it('проверяет доставку по запросу владельца без подписок и переиспользует DM-канал', async () => {
    const other = { ...owner, userId: 'other' };
    await expect(profile.get(other)).rejects.toMatchObject({ status: 403 });
    await expect(
      profile.setPreferences(other, { outbid: true, won: true, reason: 'Чужой профиль' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(profile.sendTest(other)).rejects.toMatchObject({ status: 403 });
    await expect(profile.get(owner)).resolves.toMatchObject({ outbid: false, won: false });
    const [first, repeated] = await Promise.all([profile.sendTest(owner), profile.sendTest(owner)]);
    expect(first).toEqual(repeated);
    fetchSpy.mockResolvedValueOnce(dmChannel()).mockResolvedValueOnce(Response.json({}));
    await delivery.run();

    expect(fetchSpy.mock.calls[0][0]).toBe('https://discord.com/api/v10/users/@me/channels');
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual({ recipient_id: discordId });
    expect(fetchSpy.mock.calls[1][0]).toBe('https://discord.com/api/v10/channels/550449/messages');
    expect(JSON.parse(fetchSpy.mock.calls[1][1].body)).toMatchObject({
      allowed_mentions: { parse: [] },
      enforce_nonce: true,
    });
    await expect(profile.get(owner)).resolves.toEqual({
      available: true,
      blocked: false,
      delivered: true,
      outbid: false,
      won: false,
      testStatus: 'SENT',
    });

    expect(await profile.sendTest(owner)).not.toEqual(first);
    fetchSpy.mockResolvedValueOnce(Response.json({}));
    await delivery.run();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy.mock.calls[2][0]).toBe(fetchSpy.mock.calls[1][0]);
  });

  it.each(['open', 'send'])(
    'записывает 50007 на этапе %s и снова проверяет только по запросу',
    async (step) => {
      const { id } = await profile.sendTest(owner);
      if (step === 'send') fetchSpy.mockResolvedValueOnce(dmChannel());
      fetchSpy.mockResolvedValueOnce(Response.json({ code: 50007 }, { status: 403 }));
      await delivery.run();
      const calls = fetchSpy.mock.calls.length;
      await delivery.run(new Date(Date.now() + 600_000));
      expect(fetchSpy).toHaveBeenCalledTimes(calls);
      await expect(profile.get(owner)).resolves.toMatchObject({
        blocked: true,
        delivered: false,
        testStatus: 'FAILED',
      });
      await expect(db.discordNotification.findUnique({ where: { id } })).resolves.toMatchObject({
        status: 'FAILED',
        lastError: 'DM_BLOCKED',
        attempts: 1,
      });

      await profile.sendTest(owner);
      if (step === 'open') fetchSpy.mockResolvedValueOnce(dmChannel());
      fetchSpy.mockResolvedValueOnce(Response.json({}));
      await delivery.run();
      await expect(profile.get(owner)).resolves.toMatchObject({
        blocked: false,
        delivered: true,
        testStatus: 'SENT',
      });
    },
  );

  it('отменяет проверку после смены Discord ID или блокировки участника', async () => {
    const first = await profile.sendTest(owner);
    await db.user.update({ where: { id: owner.userId }, data: { discordId: `${discordId}0` } });
    await delivery.run();
    const second = await profile.sendTest(owner);
    await db.member.update({ where: { id: owner.memberId }, data: { blockedAt: new Date() } });
    await delivery.run();
    expect(fetchSpy).not.toHaveBeenCalled();
    const items = await db.discordNotification.findMany({
      where: { id: { in: [first.id, second.id] } },
    });
    expect(items.map((item) => item.status)).toEqual(['CANCELLED', 'CANCELLED']);
  });

  it('отклоняет ответ Create DM с чужим получателем', async () => {
    const { id } = await profile.sendTest(owner);
    fetchSpy.mockResolvedValueOnce(dmChannel('1234'));
    await delivery.run();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await expect(db.discordNotification.findUnique({ where: { id } })).resolves.toMatchObject({
      status: 'FAILED',
      lastError: 'DM_RECIPIENT_MISMATCH',
    });
  });

  it.each([
    ['WEB_URL', 'https://production.example.test'],
    ['DISCORD_BOT_TOKEN', 'different-bot-token'],
    ['DISCORD_GUILD_ID', '40449'],
    ['DISCORD_DM_ENABLED', 'false'],
  ])(
    'не отправляет и не раскрывает состояние копии очереди при отличающемся %s',
    async (name, value) => {
      await setPreferences(true, false);
      await profile.sendTest(owner);
      process.env[name] = value;
      await delivery.run();
      expect(fetchSpy).not.toHaveBeenCalled();
      await expect(profile.get(owner)).resolves.toMatchObject({ outbid: false, testStatus: null });
    },
  );

  it('делит ограничение открытия DM с каналами и переиспользует nonce при повторе отправки', async () => {
    const { id } = await profile.sendTest(owner);
    const now = new Date(Date.now() + 10);
    fetchSpy.mockResolvedValueOnce(Response.json({ retry_after: 60 }, { status: 429 }));
    await delivery.run(now);
    await db.$transaction((tx) =>
      enqueueDiscordNotification(tx, { id: channelMessageId, channelId: '123', content: 'Канал' }),
    );
    await delivery.run(new Date(now.getTime() + 1000));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await expect(db.discordNotification.findUnique({ where: { id } })).resolves.toMatchObject({
      status: 'PENDING',
      lastError: 'RATE_LIMIT',
    });

    const afterLimit = new Date(now.getTime() + 61_000);
    fetchSpy.mockResolvedValueOnce(Response.json({}));
    await delivery.run(afterLimit);
    expect(fetchSpy.mock.calls[1][0]).toBe('https://discord.com/api/v10/channels/123/messages');
    fetchSpy.mockResolvedValueOnce(dmChannel()).mockRejectedValueOnce(new Error('network'));
    await delivery.run(afterLimit);
    fetchSpy.mockResolvedValueOnce(Response.json({}));
    await delivery.run(new Date(afterLimit.getTime() + 5000));
    expect(fetchSpy).toHaveBeenCalledTimes(5);
    expect(JSON.parse(fetchSpy.mock.calls[4][1].body).nonce).toBe(
      JSON.parse(fetchSpy.mock.calls[3][1].body).nonce,
    );
    await expect(db.discordNotification.findUnique({ where: { id } })).resolves.toMatchObject({
      status: 'SENT',
      channelId: null,
    });
  });

  it('пропускает старую ревизию победителя и читает актуальную цену при отправке', async () => {
    await setPreferences(false, true);
    fetchSpy.mockResolvedValueOnce(dmChannel());
    await delivery.run();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await db.auction.update({
      where: { id: auctionId },
      data: {
        status: 'PENDING_HANDOFF',
        award: { create: { winnerId: owner.memberId, finalPrice: 42, winnerRevision: 1 } },
      },
    });
    await enqueueWin(0);
    await delivery.run();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await enqueueWin(1);
    await enqueueWin(1);
    await db.lootAward.update({ where: { auctionId }, data: { finalPrice: 38 } });
    fetchSpy.mockResolvedValueOnce(Response.json({}));
    await delivery.run();
    await delivery.run();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchSpy.mock.calls[1][1].body).content).toContain('Списано 38 ДКП');
    expect(JSON.parse(fetchSpy.mock.calls[1][1].body).content).toContain(
      `https://stage.example.test/auction?lot=${auctionId}`,
    );
  });

  it('отменяет ожидающее сообщение при отключении подписки', async () => {
    await setPreferences(true, true);
    await enqueueWin(0);
    const test = await profile.sendTest(owner);
    await setPreferences(true, false);
    await expect(profile.get(owner)).resolves.toMatchObject({ outbid: true, won: false });
    await setPreferences(true, true);
    expect(
      await db.discordNotification.findFirst({
        where: { subjectId: auctionId, kind: 'DM_WON' },
        select: { status: true },
      }),
    ).toEqual({ status: 'CANCELLED' });
    await expect(
      db.discordNotification.findUnique({ where: { id: test.id } }),
    ).resolves.toMatchObject({
      status: 'PENDING',
    });
  });

  it('пропускает старую потерю лидерства после возврата и отправляет новую', async () => {
    await setPreferences(true, false);
    fetchSpy.mockResolvedValueOnce(dmChannel());
    await delivery.run();

    async function loseLead(amount: number) {
      const bid = await db.bid.create({ data: { auctionId, memberId: rivalId, amount } });
      await db.$transaction((tx) =>
        enqueueDiscordLotDm(tx, owner.memberId, { kind: 'DM_OUTBID', auctionId, bidId: bid.id }),
      );
    }

    await loseLead(10);
    await db.bid.create({ data: { auctionId, memberId: owner.memberId, amount: 11 } });
    await loseLead(12);
    fetchSpy.mockResolvedValueOnce(Response.json({}));
    await delivery.run();
    await delivery.run();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchSpy.mock.calls[1][1].body).content).toContain('Новая ставка — 12 ДКП');
    const rows = await db.discordNotification.findMany({
      where: { subjectId: auctionId, kind: 'DM_OUTBID' },
      select: { status: true },
    });
    expect(rows.map((row) => row.status).sort()).toEqual(['CANCELLED', 'SENT']);
  });
});
