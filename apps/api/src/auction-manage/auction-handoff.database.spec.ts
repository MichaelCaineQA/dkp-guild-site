import { ForbiddenException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuctionManageService, type ManageDb } from './auction-manage.service';
import { AuctionsService, type AuctionsDb } from '../auctions/auctions.service';
import { AuctionSnapshotService, type SnapshotDb } from '../realtime/auction-snapshot';
import { BidsService, type BidsDb } from '../bids/bids.service';

const url = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

/**
 * «Ожидает выдачи» и подтверждение фактической передачи предмета (issue #388,
 * приёмка) на реальной PostgreSQL: два оператора одновременно, переназначение
 * победителя — в том числе уже выданного лота, — исторические лоты, откат при
 * сбое аудита и общий список «Завершённые».
 */
suite('Подтверждение выдачи предмета: настоящие транзакции PostgreSQL', () => {
  let db: PrismaClient;
  let manage: AuctionManageService;
  let lists: AuctionsService;
  let leaderId: string;
  let officerId: string;
  let raidLeadId: string;
  let outsiderId: string;
  let dpsId: string;
  let healerId: string;
  let eventId: string;
  let itemId: string;
  let itemName: string;
  /** Ники созданных членов — для сверки строк аудита и отметки о передаче. */
  const nicknames: Record<string, string> = {};

  /** Ранги — только в акторах: права сервиса читаются из актора, не из строки члена. */
  const LEADER = { memberId: '', isAdmin: false, rank: 'GUILD_LEADER' };
  const OFFICER = { memberId: '', isAdmin: false, rank: 'OFFICER' };
  const RAID_LEAD = { memberId: '', isAdmin: false, rank: 'MEMBER' };
  const MEMBER = { memberId: '', isAdmin: false, rank: 'MEMBER' };
  const RESERVE_ADMIN = { memberId: null, isAdmin: true, rank: null };

  const created = {
    members: [] as string[],
    events: [] as string[],
    types: [] as string[],
    items: [] as string[],
  };
  const lotIds: string[] = [];

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.pathname.endsWith('_test'))
      throw new Error('Только локальная *_test');
    db = new PrismaClient({ datasourceUrl: url });
  });

  const makeLot = async (
    data: { status?: 'OPEN' | 'PENDING_HANDOFF' | 'CLOSED' | 'CANCELLED' } = {},
  ) => {
    const drop = await db.lootDrop.create({ data: { eventId, itemId } });
    const row = await db.auction.create({
      data: {
        lootDropId: drop.id,
        startPrice: 100,
        step: 5,
        durationSec: 86_400,
        timerFromFirstBid: false,
        antiSnipeSec: 600,
        antiSnipeExtendSec: 600,
        markupPct: 50,
        targetRoles: ['DPS'],
        endsAt: new Date(Date.now() + 3_600_000),
        ...(data.status ? { status: data.status } : {}),
      },
    });
    lotIds.push(row.id);
    return row.id;
  };

  /** Лот в ожидании выдачи: игрок побеждает ставкой 100 (полная цена 150), торги окончены. */
  const awaitingLot = async (winner: string) => {
    const lotId = await makeLot();
    await db.bid.create({
      data: { auctionId: lotId, memberId: winner, amount: 100, fullCost: 150, markupPct: 50 },
    });
    await manage.closeEarly(lotId, { comment: 'торги окончены' }, LEADER);
    return lotId;
  };

  const placeBid = (auctionId: string, memberId: string, amount: number) =>
    new BidsService(db as unknown as BidsDb).place(
      auctionId,
      { amount },
      { memberId, isAdmin: false },
    );

  /** Та же база, но запись аудита внутри транзакции падает: проверка отката действия целиком. */
  const failingAuditDb = (): unknown =>
    new Proxy(db, {
      get(target, prop) {
        if (prop === '$transaction')
          return (work: (tx: unknown) => Promise<unknown>, options: unknown) =>
            target.$transaction(
              (tx) =>
                work(
                  new Proxy(tx, {
                    get(t, k) {
                      if (k === 'auditLog')
                        return {
                          create: async () => {
                            throw new Error('injected failure');
                          },
                        };
                      return Reflect.get(t, k);
                    },
                  }),
                ),
              options as never,
            );
        return Reflect.get(target, prop);
      },
    });

  const balanceOf = async (memberId: string) => {
    const entries = await db.dkpEntry.findMany({ where: { memberId }, select: { amount: true } });
    return entries.reduce((sum, row) => sum + row.amount, 0);
  };

  const statusOf = async (lotId: string) =>
    (await db.auction.findUniqueOrThrow({ where: { id: lotId } })).status;

  const awardOf = (lotId: string) =>
    db.lootAward.findUniqueOrThrow({ where: { auctionId: lotId }, include: { handedOffBy: true } });

  const handoffAudits = (lotId: string) =>
    db.auditLog.findMany({ where: { action: 'AUCTION_HANDOFF_CONFIRM', entityId: lotId } });

  beforeEach(async () => {
    const suffix = randomUUID().slice(0, 10);
    const mk = async (nickname: string) => {
      const row = await db.member.create({ data: { nickname: `ho-${nickname}-${suffix}` } });
      created.members.push(row.id);
      nicknames[row.id] = row.nickname;
      return row.id;
    };
    leaderId = await mk('leader');
    officerId = await mk('officer');
    raidLeadId = await mk('rl');
    outsiderId = await mk('outsider');
    dpsId = await mk('dps');
    healerId = await mk('heal');
    LEADER.memberId = leaderId;
    OFFICER.memberId = officerId;
    RAID_LEAD.memberId = raidLeadId;
    MEMBER.memberId = outsiderId;

    const type = await db.eventType.create({ data: { name: `ho-${suffix}` } });
    created.types.push(type.id);
    const event = await db.event.create({
      data: {
        name: 'Выдача',
        eventTypeId: type.id,
        raidLeadId,
        creatorId: leaderId,
        mode: 'PVE',
        startsAt: new Date('2027-03-03T17:00:00Z'),
        endsAt: new Date('2027-03-03T19:00:00Z'),
        dkpReward: 10,
      },
    });
    eventId = event.id;
    created.events.push(eventId);
    const item = await db.item.create({
      data: { name: `ho-item-${suffix}`, targetRoles: ['DPS'], defaultStartPrice: 100 },
    });
    itemId = item.id;
    itemName = item.name;
    created.items.push(itemId);
    manage = new AuctionManageService(db as unknown as ManageDb);
    lists = new AuctionsService(db as unknown as AuctionsDb);
    for (const memberId of [dpsId, healerId]) {
      await db.dkpEntry.create({
        data: { memberId, type: 'MANUAL_EARN', amount: 1000, comment: 'тест' },
      });
    }
  });

  afterAll(async () => {
    if (!db) return;
    // FK-безопасный порядок: сначала ссылки на лоты и членов, затем сами ряды.
    await db.auditLog.deleteMany({
      where: { OR: [{ entityId: { in: lotIds } }, { actorMemberId: { in: created.members } }] },
    });
    await db.bid.deleteMany({ where: { auctionId: { in: lotIds } } });
    await db.lootAward.deleteMany({ where: { auctionId: { in: lotIds } } });
    await db.dkpEntry.deleteMany({
      where: { OR: [{ auctionId: { in: lotIds } }, { memberId: { in: created.members } }] },
    });
    await db.auction.deleteMany({ where: { id: { in: lotIds } } });
    await db.lootDrop.deleteMany({ where: { eventId: { in: created.events } } });
    await db.event.deleteMany({ where: { id: { in: created.events } } });
    await db.eventType.deleteMany({ where: { id: { in: created.types } } });
    await db.item.deleteMany({ where: { id: { in: created.items } } });
    await db.member.deleteMany({ where: { id: { in: created.members } } });
    await db.$disconnect();
  });

  it('подтверждение закрывает лот: автор, время и аудит сохранены, ДКП списаны один раз', async () => {
    const lotId = await awaitingLot(dpsId);
    // Ставки прекращены: победитель и цена зафиксированы.
    await expect(placeBid(lotId, healerId, 155)).rejects.toThrow(/Лот не принимает ставки/);
    expect(await statusOf(lotId)).toBe('PENDING_HANDOFF');

    const before = await balanceOf(dpsId);
    expect(before).toBe(1000 - 150);
    const result = await manage.confirmHandoff(lotId, { winnerId: dpsId }, OFFICER);
    expect(result).toMatchObject({
      repeated: false,
      lot: { id: lotId, status: 'CLOSED' },
      winner: {
        memberId: dpsId,
        finalPrice: 150,
        handedOffBy: nicknames[officerId],
      },
    });

    const award = await awardOf(lotId);
    expect(award.handedOffById).toBe(officerId);
    expect(award.handedOffByAdmin).toBe(false);
    expect(award.handedOffBy?.nickname).toBe(nicknames[officerId]);
    expect(Math.abs(award.handedOffAt!.getTime() - Date.now())).toBeLessThan(30_000);
    expect(award.handedOffAt!.toISOString()).toBe(result.winner!.handedOffAt);
    // Списание одно — при окончании торгов; подтверждение ДКП не меняет.
    expect(await balanceOf(dpsId)).toBe(before);
    expect(await db.dkpEntry.count({ where: { auctionId: lotId } })).toBe(1);

    const audit = await handoffAudits(lotId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorMemberId: officerId,
      actorIsAdmin: false,
      entityType: 'Auction',
      comment: `Лот «${itemName}»: выдача подтверждена — получатель ${nicknames[dpsId]}, 150 ДКП`,
    });

    // Отметка видна в списке, лут-логе и снимке realtime.
    const row = (await lists.list({ status: 'CLOSED', limit: 100 }, null)).entries.find(
      (item) => item.id === lotId,
    )!;
    expect(row.status).toBe('CLOSED');
    expect(row.winner).toMatchObject({
      handedOffAt: award.handedOffAt!.toISOString(),
      handedOffBy: nicknames[officerId],
    });
    const log = (await lists.lootLog({ memberId: dpsId })).entries.find(
      (item) => item.lotId === lotId,
    )!;
    expect(log).toMatchObject({
      lotStatus: 'CLOSED',
      handedOffAt: award.handedOffAt!.toISOString(),
    });
    const snapshot = await new AuctionSnapshotService(db as unknown as SnapshotDb).liveState(lotId);
    expect(snapshot!.lot.status).toBe('CLOSED');
    expect(snapshot!.winner).toMatchObject({ handedOffBy: nicknames[officerId] });
  });

  it('два оператора подтверждают одновременно: отметка и аудит одни, второй получает повтор', async () => {
    for (let round = 0; round < 4; round += 1) {
      const lotId = await awaitingLot(dpsId);
      const results = await Promise.all([
        manage.confirmHandoff(lotId, { winnerId: dpsId }, OFFICER),
        manage.confirmHandoff(lotId, { winnerId: dpsId }, LEADER),
      ]);
      expect(results.map((result) => result.repeated).sort()).toEqual([false, true]);
      // Автор — тот, кто успел первым; обе отметки называют одного получателя.
      const award = await awardOf(lotId);
      expect([officerId, leaderId]).toContain(award.handedOffById);
      expect(await statusOf(lotId)).toBe('CLOSED');
      expect(await handoffAudits(lotId)).toHaveLength(1);
      expect(await db.dkpEntry.count({ where: { auctionId: lotId } })).toBe(1);
      expect(await db.lootAward.count({ where: { auctionId: lotId } })).toBe(1);
    }
  });

  it('право проверяет сервер: рядовой и РЛ получают 403, резервный админ подтверждает как «Администратор»', async () => {
    const lotId = await awaitingLot(dpsId);
    for (const actor of [MEMBER, RAID_LEAD]) {
      await expect(manage.confirmHandoff(lotId, { winnerId: dpsId }, actor)).rejects.toThrow(
        ForbiddenException,
      );
    }
    expect((await awardOf(lotId)).handedOffAt).toBeNull();
    expect(await handoffAudits(lotId)).toHaveLength(0);

    const result = await manage.confirmHandoff(lotId, { winnerId: dpsId }, RESERVE_ADMIN);
    expect(result.winner).toMatchObject({ handedOffBy: 'Администратор' });
    expect(await awardOf(lotId)).toMatchObject({ handedOffById: null, handedOffByAdmin: true });
    expect(await handoffAudits(lotId)).toMatchObject([{ actorMemberId: null, actorIsAdmin: true }]);
  });

  it('победителя переназначили: подтверждение для прежнего получателя — 409, для нового — засчитывается', async () => {
    const lotId = await awaitingLot(dpsId);
    await manage.assignWinner(
      lotId,
      { requestId: randomUUID(), winnerId: healerId, price: 90, comment: 'победитель ошибся' },
      LEADER,
    );
    await expect(manage.confirmHandoff(lotId, { winnerId: dpsId }, OFFICER)).rejects.toThrow(
      /Победитель лота изменён/,
    );
    expect((await awardOf(lotId)).handedOffAt).toBeNull();
    expect(await handoffAudits(lotId)).toHaveLength(0);

    const result = await manage.confirmHandoff(lotId, { winnerId: healerId }, OFFICER);
    expect(result).toMatchObject({
      repeated: false,
      lot: { status: 'CLOSED' },
      winner: { memberId: healerId, finalPrice: 90 },
    });
    expect((await awardOf(lotId)).winnerId).toBe(healerId);
  });

  it('переназначение уже выданного лота: лот снова ждёт выдачи, финансовые корректировки сохраняются', async () => {
    const lotId = await awaitingLot(dpsId);
    await manage.confirmHandoff(lotId, { winnerId: dpsId }, OFFICER);
    expect(await statusOf(lotId)).toBe('CLOSED');
    const dpsBefore = await balanceOf(dpsId);
    const healerBefore = await balanceOf(healerId);

    const result = await manage.assignWinner(
      lotId,
      { requestId: randomUUID(), winnerId: healerId, price: 90, comment: 'передали другому' },
      LEADER,
    );
    expect(result.refund).toMatchObject({ memberId: dpsId, amount: 150 });
    // Отметка принадлежит получателю: новый ждёт своего подтверждения.
    expect(result.lot.status).toBe('PENDING_HANDOFF');
    expect(result.winner).toMatchObject({
      memberId: healerId,
      finalPrice: 90,
      handedOffAt: null,
      handedOffBy: null,
    });
    expect(await statusOf(lotId)).toBe('PENDING_HANDOFF');
    expect(await awardOf(lotId)).toMatchObject({
      winnerId: healerId,
      finalPrice: 90,
      handedOffAt: null,
      handedOffById: null,
      handedOffByAdmin: false,
    });
    // Журнал не переписан: списание, возврат прежнему и списание с нового — историей.
    const entries = await db.dkpEntry.findMany({
      where: { auctionId: lotId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(entries.map((entry) => [entry.memberId, entry.amount])).toEqual([
      [dpsId, -150],
      [dpsId, 150],
      [healerId, -90],
    ]);
    expect(await balanceOf(dpsId)).toBe(dpsBefore + 150);
    expect(await balanceOf(healerId)).toBe(healerBefore - 90);

    // Подтверждение прежнего получателя за нового не засчитывается.
    await expect(manage.confirmHandoff(lotId, { winnerId: dpsId }, OFFICER)).rejects.toThrow(
      /Победитель лота изменён/,
    );
    const again = await manage.confirmHandoff(lotId, { winnerId: healerId }, OFFICER);
    expect(again.repeated).toBe(false);
    expect(again.winner).toMatchObject({ memberId: healerId, handedOffBy: nicknames[officerId] });
    expect(await statusOf(lotId)).toBe('CLOSED');
    expect(await handoffAudits(lotId)).toHaveLength(2);
    expect(await db.dkpEntry.count({ where: { auctionId: lotId } })).toBe(3);
  });

  it('смена только цены у того же получателя сохраняет отметку о выдаче', async () => {
    const lotId = await awaitingLot(dpsId);
    const first = await manage.confirmHandoff(lotId, { winnerId: dpsId }, OFFICER);
    const result = await manage.assignWinner(
      lotId,
      { requestId: randomUUID(), winnerId: dpsId, price: 120, comment: 'скорректировали цену' },
      LEADER,
    );
    expect(result.refund).toMatchObject({ memberId: dpsId, amount: 150 });
    expect(result.lot.status).toBe('CLOSED');
    expect(result.winner).toMatchObject({
      memberId: dpsId,
      finalPrice: 120,
      handedOffAt: first.winner!.handedOffAt,
      handedOffBy: nicknames[officerId],
    });
    expect(await handoffAudits(lotId)).toHaveLength(1);
  });

  it('лот без победителя не ждёт выдачи, а назначенный вручную получатель — ждёт и подтверждается', async () => {
    const lotId = await makeLot({ status: 'CLOSED' }); // закрылся без ставок
    await expect(manage.confirmHandoff(lotId, { winnerId: dpsId }, OFFICER)).rejects.toThrow(
      /без победителя/,
    );

    await manage.assignWinner(
      lotId,
      { requestId: randomUUID(), winnerId: healerId, price: 40, comment: 'выдали вручную' },
      LEADER,
    );
    expect(await statusOf(lotId)).toBe('PENDING_HANDOFF');
    const result = await manage.confirmHandoff(lotId, { winnerId: healerId }, OFFICER);
    expect(result).toMatchObject({
      repeated: false,
      lot: { status: 'CLOSED' },
      winner: { memberId: healerId, finalPrice: 40 },
    });
  });

  it('лот, завершённый до появления отметки, остаётся завершённым: автор и время не выдумываются', async () => {
    // Данные «до #388»: закрытый лот с записью выдачи без отметки о передаче.
    const legacy = await makeLot({ status: 'CLOSED' });
    await db.lootAward.create({
      data: { auctionId: legacy, winnerId: dpsId, finalPrice: 100, markupPct: 0 },
    });
    const before = await awardOf(legacy);
    expect(before).toMatchObject({
      handedOffAt: null,
      handedOffById: null,
      handedOffByAdmin: false,
    });

    await expect(manage.confirmHandoff(legacy, { winnerId: dpsId }, OFFICER)).rejects.toThrow(
      /уже завершён/,
    );
    expect(await awardOf(legacy)).toEqual(before);
    expect(await statusOf(legacy)).toBe('CLOSED');
    expect(await handoffAudits(legacy)).toHaveLength(0);
  });

  it('общий список «Завершённые»: ожидающие выдачи первыми, затем завершённые — новые сверху', async () => {
    // Данные «до #388»: закрытый лот с записью выдачи без отметки о передаче.
    const legacy = await makeLot({ status: 'CLOSED' });
    await db.lootAward.create({
      data: { auctionId: legacy, winnerId: dpsId, finalPrice: 100, markupPct: 0 },
    });
    const delivered = await awaitingLot(dpsId);
    await manage.confirmHandoff(delivered, { winnerId: dpsId }, OFFICER);
    const awaiting = await awaitingLot(healerId);
    const cancelled = await makeLot({ status: 'CANCELLED' });
    const open = await makeLot();

    const rows = (await lists.list({ status: 'CLOSED', limit: 100 }, null)).entries;
    const position = (id: string) => rows.findIndex((row) => row.id === id);
    expect(position(awaiting)).toBeGreaterThanOrEqual(0);
    expect(position(awaiting)).toBeLessThan(position(delivered));
    expect(position(delivered)).toBeLessThan(position(legacy));
    expect(rows.find((row) => row.id === awaiting)).toMatchObject({
      status: 'PENDING_HANDOFF',
      winner: { memberId: healerId, finalPrice: 150, handedOffAt: null, handedOffBy: null },
    });
    expect(rows.find((row) => row.id === delivered)).toMatchObject({
      status: 'CLOSED',
      winner: {
        memberId: dpsId,
        handedOffAt: expect.any(String),
        handedOffBy: nicknames[officerId],
      },
    });
    expect(rows.find((row) => row.id === legacy)).toMatchObject({
      status: 'CLOSED',
      winner: { memberId: dpsId, finalPrice: 100, handedOffAt: null, handedOffBy: null },
    });

    // Отменённые и открытые остаются в своих вкладках, ожидающих там нет.
    expect(
      (await lists.list({ status: 'CANCELLED', limit: 100 }, null)).entries.map((row) => row.id),
    ).toContain(cancelled);
    const live = (await lists.list({ status: 'OPEN', limit: 100 }, null)).entries;
    expect(live.map((row) => row.id)).toContain(open);
    for (const tab of ['OPEN', 'CANCELLED'] as const) {
      const other = (await lists.list({ status: tab, limit: 100 }, null)).entries;
      expect(other.some((row) => row.id === awaiting || row.id === delivered)).toBe(false);
    }
  });

  it('сбой аудита откатывает подтверждение целиком: лот всё ещё ждёт выдачи', async () => {
    const lotId = await awaitingLot(dpsId);
    const broken = new AuctionManageService(failingAuditDb() as unknown as ManageDb);
    await expect(broken.confirmHandoff(lotId, { winnerId: dpsId }, OFFICER)).rejects.toThrow(
      'injected failure',
    );
    expect(await statusOf(lotId)).toBe('PENDING_HANDOFF');
    expect(await awardOf(lotId)).toMatchObject({
      handedOffAt: null,
      handedOffById: null,
      handedOffByAdmin: false,
    });
    // После отката подтверждение выполняется штатно.
    const result = await manage.confirmHandoff(lotId, { winnerId: dpsId }, OFFICER);
    expect(result.repeated).toBe(false);
    expect(await statusOf(lotId)).toBe('CLOSED');
    expect(await handoffAudits(lotId)).toHaveLength(1);
  });
});
