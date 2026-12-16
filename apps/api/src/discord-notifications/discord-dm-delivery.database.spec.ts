import { randomInt, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { AuctionCloseService, type CloseDb } from '../auction-close/auction-close.service';
import { AuctionManageService, type ManageDb } from '../auction-manage/auction-manage.service';
import { BidsService, type BidsDb } from '../bids/bids.service';
import { PrismaService } from '../prisma/prisma.service';
import { DiscordDeliveryService } from './discord-delivery.service';
import { DiscordDmProfileService } from './discord-dm-profile.service';
import { discordDmConfig, enqueueDiscordLotDm } from './discord-dm-outbox';
import { enqueueDiscordNotification } from './discord-outbox';
import { scanDiscordDmReminders } from './discord-extra-dms';
import { enqueueLotCreated } from './lot-result-notifications';

const url = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Личные сообщения Discord через общую очередь', () => {
  const env = {
    DISCORD_BOT_TOKEN: 'test-dm-token',
    DISCORD_GUILD_ID: '90449',
    DISCORD_DM_ENABLED: 'true',
    DISCORD_DM_ALLOWED_IDS: 'all',
    WEB_URL: 'https://stage.example.test',
  };
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  let db: PrismaClient;
  let delivery: DiscordDeliveryService;
  let profile: DiscordDmProfileService;
  let bids: BidsService;
  let closer: AuctionCloseService;
  let manage: AuctionManageService;
  let fetchSpy: jest.SpyInstance;
  let owner: { memberId: string; userId: string };
  let discordId: string;
  let auctionId: string;
  let channelMessageId: string;
  let itemId: string;
  let itemName: string;
  let rivalId: string;
  const admin = { memberId: null, isAdmin: true, rank: null };
  const reason = { comment: 'Проверка уведомлений лота' };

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
    bids = new BidsService(db as unknown as BidsDb);
    closer = new AuctionCloseService(db as unknown as CloseDb, undefined, 0);
    manage = new AuctionManageService(db as unknown as ManageDb);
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
    itemName = item.name;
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
    await db.auditLog.deleteMany({
      where: { OR: [{ actorMemberId: owner.memberId }, { entityId: auctionId }] },
    });
    await db.dkpEntry.deleteMany({ where: { memberId: { in: [owner.memberId, rivalId] } } });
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

  function fundBidders() {
    return db.dkpEntry.createMany({
      data: [owner.memberId, rivalId].map((memberId) => ({
        memberId,
        type: 'MANUAL_EARN',
        amount: 1000,
      })),
    });
  }

  function placeBid(memberId: string, amount: number) {
    return bids.place(auctionId, { amount }, { memberId, isAdmin: false });
  }

  function lotMessages(kind: 'DM_WON' | 'DM_OUTBID') {
    return db.discordNotification.findMany({ where: { subjectId: auctionId, kind } });
  }

  async function openDm(outbid: boolean, won: boolean) {
    await setPreferences(outbid, won);
    fetchSpy.mockResolvedValueOnce(dmChannel());
    await delivery.run();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockClear();
  }

  async function expectMessage(...content: string[]) {
    fetchSpy.mockResolvedValueOnce(Response.json({}));
    await delivery.run();
    await delivery.run();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('https://discord.com/api/v10/channels/550449/messages');
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    for (const fragment of [
      itemName,
      `https://stage.example.test/auction?lot=${auctionId}`,
      ...content,
    ]) {
      expect(body.content).toContain(fragment);
    }
  }

  it('сообщает о новом лоте по ID архибосс-пожелания и не повторяет объявление', async () => {
    await openDm(true, false);
    await profile.setPreferences(owner, { outbid: true, won: false, wish: true, reason: 'Лоты' });
    await db.member.update({
      where: { id: owner.memberId },
      data: { preferredArchbossItemId: itemId },
    });
    const lot = { itemId, itemName, startPrice: 0 };
    await enqueueLotCreated(db, auctionId, lot);
    await enqueueLotCreated(db, auctionId, lot);
    await expectMessage('Выставили желаемый предмет', '0 ДКП');
    expect(
      await db.discordNotification.count({ where: { subjectId: auctionId, kind: 'DM_WISH' } }),
    ).toBe(1);
  });

  it('откладывает напоминание о лоте при продлении и отправляет один раз за раунд', async () => {
    await openDm(true, false);
    await profile.setPreferences(owner, {
      outbid: true,
      won: false,
      lotEnding: true,
      reason: 'Лоты',
    });
    await db.bid.create({ data: { auctionId, memberId: owner.memberId, amount: 1 } });
    const now = new Date(Date.now() + 1000);
    await db.auction.update({
      where: { id: auctionId },
      data: { endsAt: new Date(+now + 10 * 60_000) },
    });
    const config = discordDmConfig()!;
    await scanDiscordDmReminders(db, config, now);
    const endsAt = new Date(+now + 60 * 60_000);
    await db.auction.update({ where: { id: auctionId }, data: { endsAt } });
    await delivery.run(now);
    expect(fetchSpy).not.toHaveBeenCalled();
    const due = new Date(+now + 30 * 60_000);
    expect(
      await db.discordNotification.findFirst({
        where: { subjectId: auctionId, kind: 'DM_LOT_ENDING' },
      }),
    ).toMatchObject({ status: 'PENDING', availableAt: due, attempts: 0 });
    fetchSpy.mockResolvedValueOnce(Response.json({}));
    await scanDiscordDmReminders(db, config, due);
    await delivery.run(due);
    await scanDiscordDmReminders(db, config, due);
    await delivery.run(due);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][1].body).toContain('скоро закончатся');
  });

  it('проверяет запись на добровольный ивент при постановке и отправке', async () => {
    await openDm(true, false);
    await profile.setPreferences(owner, {
      outbid: true,
      won: false,
      eventReminder: true,
      reason: 'Ивенты',
    });
    const eventType = await db.eventType.create({ data: { name: randomUUID() } });
    const now = new Date(Date.now() + 1000);
    const startsAt = new Date(+now + 10 * 60_000);
    const event = await db.event.create({
      data: {
        eventTypeId: eventType.id,
        mode: 'PVE',
        participation: 'VOLUNTARY',
        raidLeadId: owner.memberId,
        startsAt,
        endsAt: new Date(+startsAt + 60 * 60_000),
        dkpReward: 0,
      },
    });
    try {
      const config = discordDmConfig()!;
      await scanDiscordDmReminders(db, config, now);
      expect(await db.discordNotification.count({ where: { subjectId: event.id } })).toBe(0);
      await db.eventSignup.create({ data: { eventId: event.id, memberId: owner.memberId } });
      await scanDiscordDmReminders(db, config, now);
      await db.eventSignup.deleteMany({ where: { eventId: event.id } });
      await delivery.run(now);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(
        await db.discordNotification.findFirst({ where: { subjectId: event.id } }),
      ).toMatchObject({ status: 'CANCELLED' });
    } finally {
      await db.event.delete({ where: { id: event.id } });
      await db.eventType.delete({ where: { id: eventType.id } });
    }
  });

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
      wish: false,
      lotEnding: false,
      eventReminder: false,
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

  it('ограничивает профиль, постановку в очередь и отправку списком тестовых получателей', async () => {
    await openDm(true, true);
    await fundBidders();
    const pending = await profile.sendTest(owner);
    process.env.DISCORD_DM_ALLOWED_IDS = '1234, 5678';

    await expect(profile.get(owner)).resolves.toMatchObject({
      available: false,
      outbid: false,
      won: false,
      testStatus: null,
    });
    await expect(profile.sendTest(owner)).rejects.toMatchObject({ status: 403 });
    await expect(setPreferences(false, true)).rejects.toMatchObject({ status: 403 });
    await placeBid(owner.memberId, 10);
    await placeBid(rivalId, 11);
    expect(await lotMessages('DM_OUTBID')).toEqual([]);
    await delivery.run();
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(
      db.discordNotification.findUnique({ where: { id: pending.id } }),
    ).resolves.toMatchObject({ status: 'CANCELLED', attempts: 0 });

    process.env.DISCORD_DM_ALLOWED_IDS = `1234, ${discordId}`;
    await expect(profile.get(owner)).resolves.toMatchObject({ available: true });
    await expect(profile.sendTest(owner)).resolves.not.toEqual(pending);
    fetchSpy.mockResolvedValueOnce(Response.json({}));
    await delivery.run();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each(['пустой', 'некорректный'])(
    'закрывает DM, если список %s, сохраняя отправку в общий канал',
    async (list) => {
      process.env.DISCORD_DM_ALLOWED_IDS = list === 'пустой' ? '' : `${discordId}, ошибка`;
      await expect(profile.get(owner)).resolves.toMatchObject({ available: false });
      await expect(profile.sendTest(owner)).rejects.toMatchObject({ status: 403 });
      await db.$transaction((tx) =>
        enqueueDiscordNotification(tx, {
          id: channelMessageId,
          channelId: '123',
          content: 'Канал',
        }),
      );
      fetchSpy.mockResolvedValueOnce(Response.json({}));
      await delivery.run();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0][0]).toBe('https://discord.com/api/v10/channels/123/messages');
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

  it('после возврата лидерства пропускает прежнее событие и отправляет новое без дублей', async () => {
    await openDm(true, false);
    await fundBidders();
    await placeBid(owner.memberId, 8);
    await placeBid(owner.memberId, 9);
    await expect(placeBid(rivalId, 9)).rejects.toMatchObject({ status: 400 });
    expect(await lotMessages('DM_OUTBID')).toEqual([]);

    await placeBid(rivalId, 10);
    await placeBid(owner.memberId, 11);
    const competing = await Promise.allSettled([placeBid(rivalId, 12), placeBid(rivalId, 12)]);
    expect(competing.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    await delivery.run();
    expect(fetchSpy).not.toHaveBeenCalled();
    await expectMessage('Новая ставка — 12 ДКП');
    expect((await lotMessages('DM_OUTBID')).map((row) => row.status).sort()).toEqual([
      'CANCELLED',
      'SENT',
    ]);
  });

  it('не ставит DM о перебитой ставке в живой раздаче', async () => {
    await openDm(true, false);
    await fundBidders();
    await db.auction.update({
      where: { id: auctionId },
      data: { timerFromFirstBid: true, endsAt: null, durationSec: 90 },
    });
    await placeBid(owner.memberId, 10);
    await placeBid(rivalId, 11);
    expect(await lotMessages('DM_OUTBID')).toEqual([]);
  });

  it.each(['restart', 'cancel', 'closeEarly'] as const)(
    'пропускает ожидающее сообщение о ставке после %s',
    async (action) => {
      await openDm(true, false);
      await fundBidders();
      await placeBid(owner.memberId, 10);
      await placeBid(rivalId, 11);
      expect(await lotMessages('DM_OUTBID')).toHaveLength(1);

      await manage[action](auctionId, reason, admin);
      await delivery.run();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await lotMessages('DM_OUTBID')).toMatchObject([{ status: 'CANCELLED' }]);
      expect(await lotMessages('DM_WON')).toEqual([]);
    },
  );

  it.each(['auto', 'early'] as const)(
    'сообщает победителю фактическое списание после закрытия %s',
    async (mode) => {
      await openDm(false, true);
      await fundBidders();
      await db.auction.update({
        where: { id: auctionId },
        data: { targetRoles: ['DPS'], markupPct: 50 },
      });
      await placeBid(owner.memberId, 40);
      if (mode === 'auto') {
        await db.auction.update({
          where: { id: auctionId },
          data: { endsAt: new Date(0) },
        });
        await closer.closeExpiredLot(auctionId);
        await closer.closeExpiredLot(auctionId);
      } else {
        await manage.closeEarly(auctionId, reason, admin);
      }

      await expectMessage('Вы выиграли', 'Списано 60 ДКП', 'Ожидает выдачи');
      expect(await lotMessages('DM_WON')).toMatchObject([{ status: 'SENT' }]);
      expect(await db.dkpEntry.findMany({ where: { auctionId } })).toMatchObject([
        { memberId: owner.memberId, amount: -60 },
      ]);
    },
  );

  it('заменяет ожидающее DM при назначении и сохраняет его при исправлении цены', async () => {
    await openDm(false, true);
    const assign = (winnerId: string, price: number) =>
      manage.assignWinner(
        auctionId,
        { ...reason, winnerId, price, requestId: randomUUID() },
        admin,
      );
    await manage.closeEarly(auctionId, reason, admin);
    expect(await lotMessages('DM_WON')).toEqual([]);
    await assign(owner.memberId, 42);
    const [original] = await lotMessages('DM_WON');
    expect(original).toMatchObject({ dmWinnerRevision: 0, status: 'PENDING' });
    await assign(rivalId, 35);
    expect(await lotMessages('DM_WON')).toMatchObject([{ id: original.id, status: 'CANCELLED' }]);
    await assign(owner.memberId, 40);
    const pending = (await lotMessages('DM_WON')).find((row) => row.status === 'PENDING');
    expect(pending).toMatchObject({ dmWinnerRevision: 2 });
    await assign(owner.memberId, 38);
    await expectMessage('Списано 38 ДКП', 'Ожидает выдачи');
    expect((await lotMessages('DM_WON')).find((row) => row.status === 'SENT')?.id).toBe(
      pending!.id,
    );
  });
});
