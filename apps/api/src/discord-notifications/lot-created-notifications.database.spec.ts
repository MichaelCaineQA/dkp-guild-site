import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  AuctionManageService,
  type ManageActor,
  type ManageDb,
} from '../auction-manage/auction-manage.service';
import { AuctionsService, type AuctionsDb } from '../auctions/auctions.service';
import { BidsService, type BidsDb } from '../bids/bids.service';
import type { EventsActor } from '../events/events.service';
import { ItemsService, type ItemsDb } from '../items/items.service';
import { LootService, type LootDb } from '../loot/loot.service';
import { PrismaService } from '../prisma/prisma.service';
import { DiscordDeliveryService } from './discord-delivery.service';
import { enqueueLotCreated } from './lot-result-notifications';

const url = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

/** Анонс выставленного лота (#390): создание лота и Discord-очередь на настоящей PostgreSQL. */
suite('Lot created announcements on PostgreSQL', () => {
  let db: PrismaClient;
  let loot: LootService;
  let auctions: AuctionsService;
  let manage: AuctionManageService;
  let delivery: DiscordDeliveryService;
  let fetchSpy: jest.SpyInstance;
  let ownsSetting = false;
  let members: string[] = [];
  let eventTypeId: string;
  let eventId: string;
  const itemIds: string[] = [];
  let itemId: string;
  let itemName: string;
  const oldToken = process.env.DISCORD_BOT_TOKEN;
  const oldGuild = process.env.DISCORD_GUILD_ID;
  /** Ранги — только в акторах: права сервисов читаются из актора, а не из строки члена. */
  const RAID_LEAD: EventsActor = { memberId: '', isAdmin: false, rank: 'MEMBER' };
  const LEADER: ManageActor = { memberId: '', isAdmin: false, rank: 'GUILD_LEADER' };
  const BIDDER = { memberId: '', isAdmin: false };
  const AUCTION_URL = new URL(
    '/auction',
    process.env.WEB_URL ?? 'http://localhost:3000',
  ).toString();
  const LONG_LOT = {
    step: 5,
    timerKind: 'OPENING' as const,
    durationValue: 1,
    durationUnit: 'DAYS' as const,
    antiSnipeSec: 600,
  };

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.pathname.endsWith('_test'))
      throw new Error('Only a local test database is allowed');
    db = new PrismaClient({ datasourceUrl: url });
    if (await db.setting.findUnique({ where: { key: 'discord.channels' } }))
      throw new Error('Lot announcement test requires an unconfigured test database');
    if (await db.discordNotification.count({ where: { guildId: '100', status: 'PENDING' } }))
      throw new Error('Lot announcement test requires an empty test queue');
    ownsSetting = true;
    process.env.DISCORD_BOT_TOKEN = 'test';
    process.env.DISCORD_GUILD_ID = '100';
    const member = (data: { combatRole?: 'DPS' }) =>
      db.member.create({ data: { nickname: `lc-${randomUUID()}`, ...data } });
    const raidLead = await member({});
    const leader = await member({});
    const bidder = await member({ combatRole: 'DPS' });
    members = [raidLead.id, leader.id, bidder.id];
    await db.dkpEntry.create({
      data: { memberId: bidder.id, type: 'MANUAL_EARN', amount: 1000, comment: 'тест' },
    });
    RAID_LEAD.memberId = raidLead.id;
    LEADER.memberId = leader.id;
    BIDDER.memberId = bidder.id;
    eventTypeId = (await db.eventType.create({ data: { name: `lc-${randomUUID()}` } })).id;
    eventId = (
      await db.event.create({
        data: {
          name: 'Анонс лота',
          eventTypeId,
          raidLeadId: raidLead.id,
          creatorId: leader.id,
          mode: 'PVE',
          startsAt: new Date('2027-03-03T17:00:00Z'),
          endsAt: new Date('2027-03-03T19:00:00Z'),
          dkpReward: 10,
        },
      })
    ).id;
    itemName = `Меч Таланры-${randomUUID()}`;
    itemId = (
      await db.item.create({
        data: { name: itemName, targetRoles: ['DPS'], defaultStartPrice: 100 },
      })
    ).id;
    itemIds.push(itemId);
    loot = new LootService(db as unknown as LootDb);
    auctions = new AuctionsService(db as unknown as AuctionsDb);
    manage = new AuctionManageService(db as unknown as ManageDb);
    delivery = new DiscordDeliveryService(db as unknown as PrismaService);
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}'));
  });

  type Channels = { guildId: string; channels: { lots: string | null } };
  const LOT_CHANNEL: Channels = { guildId: '100', channels: { lots: '400' } };
  const setChannels = (value: Channels | null) =>
    value === null
      ? db.setting.deleteMany({ where: { key: 'discord.channels' } })
      : db.setting.upsert({
          where: { key: 'discord.channels' },
          create: { key: 'discord.channels', value },
          update: { value },
        });

  beforeEach(async () => {
    await setChannels(LOT_CHANNEL);
    await db.discordDeliveryGate.update({ where: { id: 1 }, data: { resumeAt: new Date(0) } });
    fetchSpy.mockClear();
  });

  /** Убирает всё созданное спекой — по принадлежности, а не по запомненным id. */
  const cleanup = async () => {
    const drops = { OR: [{ eventId }, { itemId: { in: itemIds } }] };
    const lots = (
      await db.auction.findMany({ where: { lootDrop: drops }, select: { id: true } })
    ).map((row) => row.id);
    if (lots.length) {
      await db.discordNotification.deleteMany({ where: { subjectId: { in: lots } } });
      await db.dkpEntry.deleteMany({ where: { auctionId: { in: lots } } });
      await db.bid.deleteMany({ where: { auctionId: { in: lots } } });
      await db.lootAward.deleteMany({ where: { auctionId: { in: lots } } });
    }
    await db.discordLotCursor.deleteMany({ where: { auctionId: { startsWith: '100:' } } });
    await db.auditLog.deleteMany({ where: { actorMemberId: { in: members } } });
    await db.auction.deleteMany({ where: { lootDrop: drops } });
    await db.lootDrop.deleteMany({ where: drops });
  };

  afterEach(cleanup);

  afterAll(async () => {
    fetchSpy?.mockRestore();
    if (!db) return;
    await cleanup();
    await db.dkpEntry.deleteMany({ where: { memberId: { in: members } } });
    if (ownsSetting) await setChannels(null);
    if (eventId) await db.event.deleteMany({ where: { id: eventId } });
    if (eventTypeId) await db.eventType.deleteMany({ where: { id: eventTypeId } });
    await db.item.deleteMany({ where: { id: { in: itemIds } } });
    await db.member.deleteMany({ where: { id: { in: members } } });
    if (oldToken === undefined) delete process.env.DISCORD_BOT_TOKEN;
    else process.env.DISCORD_BOT_TOKEN = oldToken;
    if (oldGuild === undefined) delete process.env.DISCORD_GUILD_ID;
    else process.env.DISCORD_GUILD_ID = oldGuild;
    await db.$disconnect();
  });

  /** Лот вне ивента — «хранилище гильдии» (#137). */
  const standalone = (startPrice: number, property?: string) =>
    auctions.createLot(
      { itemId, startPrice, ...LONG_LOT, property },
      { memberId: LEADER.memberId, isAdmin: false },
    );

  /** Параметры живой раздачи по дропу на ивенте (план 6, п. 3). */
  const LIVE_LOT = {
    step: 1,
    timerKind: 'FIRST_BID' as const,
    durationValue: 1,
    durationUnit: 'MINUTES' as const,
    antiSnipeSec: 30,
    noBidTimeoutSec: 120,
  };

  /** Лот по дропу на ивенте — создаёт управляющий ивента. */
  const fromDrop = async (startPrice: number, property?: string) => {
    const drop = await loot.createDrop(eventId, { itemId }, RAID_LEAD, 'MEMBER');
    return loot.createLot(
      eventId,
      drop.id,
      { startPrice, ...LIVE_LOT, property },
      RAID_LEAD,
      'MEMBER',
    );
  };

  const notices = (lotId: string) =>
    db.discordNotification.findMany({ where: { subjectId: lotId }, orderBy: { createdAt: 'asc' } });
  const sent = () =>
    (fetchSpy.mock.calls as unknown as Array<[string, { body: string }]>).map((call) => ({
      url: call[0],
      content: JSON.parse(call[1].body).content as string,
    }));
  const sentContents = () => sent().map((message) => message.content);
  const announcement = (name: string, price: number) =>
    `На аукцион выставлен предмет „${name}“. Стартовая цена — ${price} ДКП\nАукцион: ${AUCTION_URL}`;
  const lotCount = () => db.auction.count({ where: { lootDrop: { itemId } } });

  it('announces a standalone lot with its item and start price and sends it once', async () => {
    const lot = await standalone(150);
    const rows = await notices(lot.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: `lot-created:100:${lot.id}`,
      guildId: '100',
      channelId: '400',
      kind: 'LOT_CREATED',
      predecessorId: null,
      status: 'PENDING',
      content: announcement(itemName, 150),
    });
    expect(
      (await db.discordLotCursor.findUniqueOrThrow({ where: { auctionId: `100:${lot.id}` } }))
        .lastNotificationId,
    ).toBe(rows[0].id);
    await delivery.run();
    await delivery.run();
    expect(sent()).toEqual([
      {
        url: 'https://discord.com/api/v10/channels/400/messages',
        content: announcement(itemName, 150),
      },
    ]);
    expect(
      JSON.parse((fetchSpy.mock.calls[0] as unknown as [string, { body: string }])[1].body)
        .allowed_mentions,
    ).toEqual({ parse: [] });
  });

  it('announces a lot from an event drop with a zero start price; a catalog item or a drop alone announces nothing', async () => {
    const catalogItem = await new ItemsService(db as unknown as ItemsDb).create(
      { name: `Справочник-${randomUUID()}`, targetRoles: ['DPS'] },
      { memberId: LEADER.memberId, isAdmin: false },
    );
    itemIds.push(catalogItem.id);
    expect(await db.discordNotification.count({ where: { guildId: '100' } })).toBe(0);
    const drop = await loot.createDrop(eventId, { itemId }, RAID_LEAD, 'MEMBER');
    expect(await db.discordNotification.count({ where: { guildId: '100' } })).toBe(0);
    const lot = await loot.createLot(
      eventId,
      drop.id,
      { startPrice: 0, ...LIVE_LOT },
      RAID_LEAD,
      'MEMBER',
    );
    expect((await notices(lot.id)).map((row) => row.content)).toEqual([announcement(itemName, 0)]);
    await delivery.run();
    expect(sentContents()).toEqual([announcement(itemName, 0)]);
  });

  it('does not repeat the announcement when the same lot is processed again', async () => {
    const lot = await standalone(150);
    for (const again of [
      { itemName: 'Другое название', startPrice: 999 },
      { itemName: 'Третье название', startPrice: 1 },
    ])
      await db.$transaction((tx) => enqueueLotCreated(tx, lot.id, again));
    expect((await notices(lot.id)).map((row) => row.content)).toEqual([
      announcement(itemName, 150),
    ]);
    await delivery.run();
    await delivery.run();
    expect(sentContents()).toEqual([announcement(itemName, 150)]);
  });

  it('announces once when the creation transaction is retried', async () => {
    let attempts = 0;
    // Первая попытка проходит целиком и падает конфликтом сериализации — как гонка в serializable().
    const retried = new Proxy(db, {
      get(target, prop) {
        if (prop === '$transaction')
          return (work: (tx: AuctionsDb) => Promise<unknown>, options: unknown) =>
            target.$transaction(async (tx) => {
              const result = await work(tx as unknown as AuctionsDb);
              attempts += 1;
              if (attempts === 1)
                throw new Prisma.PrismaClientKnownRequestError('serialization failure', {
                  code: 'P2034',
                  clientVersion: '5.0.0',
                });
              return result;
            }, options as never);
        return Reflect.get(target, prop);
      },
    });
    const lot = await new AuctionsService(retried as unknown as AuctionsDb).createLot(
      { itemId, startPrice: 150, ...LONG_LOT },
      { memberId: LEADER.memberId, isAdmin: false },
    );
    expect(attempts).toBe(2);
    expect(await lotCount()).toBe(1);
    expect((await notices(lot.id)).map((row) => row.content)).toEqual([
      announcement(itemName, 150),
    ]);
    expect(await db.discordLotCursor.count({ where: { auctionId: { startsWith: '100:' } } })).toBe(
      1,
    );
  });

  it('leaves no lot and no announcement when the creation rolls back', async () => {
    /** Очередь Discord падает после записи анонса: лот, анонс и курсор откатываются вместе. */
    const failingQueue = (target: object) =>
      new Proxy(target, {
        get(object, prop) {
          if (prop === '$transaction')
            return (work: (tx: unknown) => Promise<unknown>, options: unknown) =>
              (object as PrismaClient).$transaction(
                (tx) =>
                  work(
                    new Proxy(tx, {
                      get(transaction, key) {
                        if (key === 'discordLotCursor')
                          return {
                            update: async () => {
                              throw new Error('injected failure');
                            },
                          };
                        return Reflect.get(transaction, key);
                      },
                    }),
                  ),
                options as never,
              );
          return Reflect.get(object, prop);
        },
      });
    const actor = { memberId: LEADER.memberId, isAdmin: false };
    const counts = async () => ({
      lots: await lotCount(),
      notices: await db.discordNotification.count({
        where: { guildId: '100', kind: 'LOT_CREATED' },
      }),
      cursors: await db.discordLotCursor.count({ where: { auctionId: { startsWith: '100:' } } }),
      audits: await db.auditLog.count({
        where: { action: 'AUCTION_CREATE', actorMemberId: { in: members } },
      }),
    });
    const drop = await loot.createDrop(eventId, { itemId }, RAID_LEAD, 'MEMBER');
    const before = await counts();
    await expect(
      new AuctionsService(failingQueue(db) as unknown as AuctionsDb).createLot(
        { itemId, startPrice: 150, ...LONG_LOT },
        actor,
      ),
    ).rejects.toThrow('injected failure');
    await expect(
      new LootService(failingQueue(db) as unknown as LootDb).createLot(
        eventId,
        drop.id,
        { startPrice: 150, ...LIVE_LOT },
        RAID_LEAD,
        'MEMBER',
      ),
    ).rejects.toThrow('injected failure');
    expect(await counts()).toEqual(before);
    // Дроп зафиксирован своей транзакцией, лота по нему нет: создание проходит на том же дропе.
    const lot = await loot.createLot(
      eventId,
      drop.id,
      { startPrice: 150, ...LIVE_LOT },
      RAID_LEAD,
      'MEMBER',
    );
    expect((await notices(lot.id)).map((row) => row.content)).toEqual([
      announcement(itemName, 150),
    ]);
  });

  it('does not publish a new announcement on a bid, an extension or a restart', async () => {
    const lot = await standalone(150);
    await new BidsService(db as unknown as BidsDb).place(lot.id, { amount: 150 }, BIDDER);
    expect(await db.bid.count({ where: { auctionId: lot.id } })).toBe(1);
    await manage.extend(lot.id, { extendSec: 120, comment: 'нужно время' }, LEADER);
    await manage.restart(lot.id, { comment: 'договорились переиграть' }, LEADER);
    expect(
      (await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).roundStartedAt,
    ).not.toBeNull();
    expect((await notices(lot.id)).map((row) => [row.kind, row.content])).toEqual([
      ['LOT_CREATED', announcement(itemName, 150)],
    ]);
  });

  it('publishes its own announcement when the same item is listed as another lot', async () => {
    const first = await standalone(150);
    const second = await standalone(10);
    expect([await notices(first.id), await notices(second.id)]).toEqual([
      [expect.objectContaining({ kind: 'LOT_CREATED', content: announcement(itemName, 150) })],
      [expect.objectContaining({ kind: 'LOT_CREATED', content: announcement(itemName, 10) })],
    ]);
    for (let run = 0; run < 3; run += 1) await delivery.run();
    expect(sentContents()).toEqual([announcement(itemName, 150), announcement(itemName, 10)]);
  });

  it('stores and announces different properties for two lots of the same item', async () => {
    const first = await standalone(150, '  Шанс крит. удара  ');
    const second = await fromDrop(10, 'Уклонение *магия*');

    const { entries } = await auctions.list({ status: 'OPEN' });
    expect(entries.find((row) => row.id === first.id)?.property).toBe('Шанс крит. удара');
    expect(entries.find((row) => row.id === second.id)?.property).toBe('Уклонение *магия*');
    expect((await notices(first.id))[0].content).toContain('\nСвойство: Шанс крит. удара\n');
    expect((await notices(second.id))[0].content).toContain('\nСвойство: Уклонение \\*магия\\*\n');
  });

  it('creates lots as usual and queues nothing when lot notifications are not configured', async () => {
    // Канал лотов пуст; настройки нет вовсе; настройка чужого Discord-сервера.
    const variants: Array<Channels | null> = [
      { ...LOT_CHANNEL, channels: { lots: null } },
      null,
      { guildId: '999', channels: { lots: '400' } },
    ];
    for (const value of variants) {
      await setChannels(value);
      expect((await standalone(150)).status).toBe('OPEN');
      expect((await fromDrop(0)).status).toBe('OPEN');
    }
    // Токен бота не задан — отправитель выключен.
    delete process.env.DISCORD_BOT_TOKEN;
    try {
      await setChannels(LOT_CHANNEL);
      expect((await standalone(150)).status).toBe('OPEN');
      expect((await fromDrop(0)).status).toBe('OPEN');
    } finally {
      process.env.DISCORD_BOT_TOKEN = 'test';
    }
    expect(await lotCount()).toBe(8);
    expect(await db.discordNotification.count({ where: { guildId: '100' } })).toBe(0);
    expect(await db.discordLotCursor.count({ where: { auctionId: { startsWith: '100:' } } })).toBe(
      0,
    );
  });

  it('publishes the result after the announcement; cancellations and closes keep their rules', async () => {
    const cancelled = await standalone(150);
    await manage.cancel(cancelled.id, { comment: 'предмет передаём вне торгов' }, LEADER);
    const closed = await standalone(10);
    await manage.closeEarly(closed.id, { comment: 'торги не нужны' }, LEADER);
    for (const lot of [cancelled, closed]) {
      const [notice, result] = await notices(lot.id);
      expect(notice.kind).toBe('LOT_CREATED');
      expect(result.kind).toBe('LOT_RESULT');
      // итог становится в цепочку лота после анонса
      expect(result.predecessorId).toBe(notice.id);
    }
    // Анонс ещё не подлежит отправке — итог лота ждёт его.
    const chain = (await notices(cancelled.id)).map((row) => row.id);
    await db.discordNotification.update({
      where: { id: chain[0] },
      data: { availableAt: new Date(Date.now() + 60000) },
    });
    await delivery.run();
    expect(fetchSpy).not.toHaveBeenCalled();
    await db.discordNotification.updateMany({
      where: { id: { in: chain } },
      data: { availableAt: new Date(0) },
    });
    for (let run = 0; run < 5; run += 1) await delivery.run();
    expect(sentContents()).toEqual([
      announcement(itemName, 150),
      `Итог лота\nПредмет: ${itemName}\nСтатус: отменён\nАукцион: ${AUCTION_URL}`,
      announcement(itemName, 10),
      `Итог лота\nПредмет: ${itemName}\nСтатус: закрыт без победителя\nЛот завершён досрочно\nПричина: торги не нужны\nАукцион: ${AUCTION_URL}`,
    ]);
  });

  it('discards an undelivered announcement together with the result when notifications get disabled', async () => {
    const lot = await standalone(150);
    await setChannels({ ...LOT_CHANNEL, channels: { lots: null } });
    await manage.cancel(lot.id, { comment: 'предмет передаём вне торгов' }, LEADER);
    expect((await notices(lot.id)).map((row) => [row.kind, row.status])).toEqual([
      ['LOT_CREATED', 'CANCELLED'],
    ]);
  });

  it('uses the lot channel current at delivery and is discarded without one', async () => {
    await standalone(150);
    await setChannels({ ...LOT_CHANNEL, channels: { lots: '402' } });
    await delivery.run();
    expect(sent()).toEqual([
      {
        url: 'https://discord.com/api/v10/channels/402/messages',
        content: announcement(itemName, 150),
      },
    ]);
    const orphan = await standalone(10);
    await setChannels({ ...LOT_CHANNEL, channels: { lots: null } });
    await delivery.run();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((await notices(orphan.id)).map((row) => row.status)).toEqual(['CANCELLED']);
  });

  it('escapes Discord markup in the item name', async () => {
    const name = `Клинок [Редкий] *${randomUUID().slice(0, 8)}*`;
    const item = await db.item.create({ data: { name, targetRoles: ['DPS'] } });
    itemIds.push(item.id);
    await auctions.createLot(
      { itemId: item.id, startPrice: 10, ...LONG_LOT },
      { memberId: LEADER.memberId, isAdmin: false },
    );
    await delivery.run();
    expect(sentContents()).toEqual([
      `На аукцион выставлен предмет „${name.replace(/[\\`*_{}\[\]<>|~]/g, '\\$&')}“. ` +
        `Стартовая цена — 10 ДКП\nАукцион: ${AUCTION_URL}`,
    ]);
  });
});
