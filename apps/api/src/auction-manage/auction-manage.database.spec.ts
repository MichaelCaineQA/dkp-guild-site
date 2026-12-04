import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuctionManageService, type ManageDb } from './auction-manage.service';
import { AuctionCloseService, type CloseDb } from '../auction-close/auction-close.service';
import { BidsService, type BidsDb } from '../bids/bids.service';

const url = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

/**
 * Ручное управление лотом на реальной PostgreSQL (issue #96, приёмка):
 * права по конкретному ивенту; конкуренция ручных действий со ставками
 * и закрытием свипером; идемпотентность финансовых записей при повторе
 * запроса; атомарный откат при сбое аудита. Перезапуск и отмена только
 * Главой/Админом — #386.
 */
suite('Ручное управление лотами: настоящие транзакции PostgreSQL', () => {
  let db: PrismaClient;
  let manage: AuctionManageService;
  let closer: AuctionCloseService;
  let leaderId: string;
  let raidLeadId: string;
  let outsiderId: string;
  let dpsId: string;
  let healerId: string;
  let eventId: string;
  let itemId: string;
  let itemName: string;
  /** Ники созданных членов — для сверки полных строк аудита. */
  const nicknames: Record<string, string> = {};

  /** Глава/Админ и РЛ — реальные члены с рангами; пользователь-админ отдельно. */
  const LEADER = { memberId: '', isAdmin: false, rank: 'GUILD_LEADER' };
  const RAID_LEAD = { memberId: '', isAdmin: false, rank: 'MEMBER' };
  const OUTSIDER = { memberId: '', isAdmin: false, rank: 'MEMBER' };

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.pathname.endsWith('_test'))
      throw new Error('Только локальная *_test');
    db = new PrismaClient({ datasourceUrl: url });
  });

  const makeLot = async (
    data: { endsAt?: Date | null; status?: 'OPEN' | 'CLOSED' | 'PENDING_HANDOFF' } = {},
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
        endsAt: data.endsAt ?? new Date(Date.now() + 3_600_000),
        ...(data.status ? { status: data.status } : {}),
      },
    });
    lotIds.push(row.id);
    return row;
  };

  /** Живая раздача с первой ставкой: торговый таймер запущен, до конца минута. */
  const makeLiveLot = async (data: { createdAt: Date; noBidTimeoutSec: number }) => {
    const drop = await db.lootDrop.create({ data: { eventId, itemId } });
    const row = await db.auction.create({
      data: {
        lootDropId: drop.id,
        startPrice: 100,
        step: 5,
        durationSec: 60,
        timerFromFirstBid: true,
        antiSnipeSec: 30,
        antiSnipeExtendSec: 30,
        noBidTimeoutSec: data.noBidTimeoutSec,
        markupPct: 50,
        targetRoles: ['DPS'],
        createdAt: data.createdAt,
        firstBidAt: new Date(data.createdAt.getTime() + 30_000),
        endsAt: new Date(Date.now() + 60_000),
      },
    });
    lotIds.push(row.id);
    return row;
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

  /**
   * Свои ряды убираем сами: общий dkp_test делится с другими database-спеками,
   * а осиротевший просроченный OPEN-лот ломает их тесты свипера.
   */
  const created = {
    members: [] as string[],
    events: [] as string[],
    types: [] as string[],
    items: [] as string[],
  };
  const lotIds: string[] = [];

  beforeEach(async () => {
    const suffix = randomUUID().slice(0, 10);
    // Ранги — только в акторах: частичный unique-индекс разрешает базе одного
    // Главу, а права сервиса читаются из актора, а не из строки члена.
    const mk = async (nickname: string, combatRole?: 'DPS' | 'HEALER') => {
      const row = await db.member.create({
        data: { nickname: `mg-${nickname}-${suffix}`, ...(combatRole ? { combatRole } : {}) },
      });
      created.members.push(row.id);
      nicknames[row.id] = row.nickname;
      return row.id;
    };
    leaderId = await mk('leader');
    raidLeadId = await mk('rl');
    outsiderId = await mk('outsider');
    dpsId = await mk('dps', 'DPS');
    healerId = await mk('heal', 'HEALER');
    LEADER.memberId = leaderId;
    RAID_LEAD.memberId = raidLeadId;
    OUTSIDER.memberId = outsiderId;

    const type = await db.eventType.create({ data: { name: `mg-${suffix}` } });
    created.types.push(type.id);
    const event = await db.event.create({
      data: {
        name: 'Управление',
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
      data: { name: `mg-item-${suffix}`, targetRoles: ['DPS'], defaultStartPrice: 100 },
    });
    itemId = item.id;
    itemName = item.name;
    created.items.push(itemId);
    manage = new AuctionManageService(db as unknown as ManageDb);
    closer = new AuctionCloseService(db as unknown as CloseDb, undefined, 0);
    for (const memberId of [leaderId, dpsId, healerId]) {
      await db.dkpEntry.create({
        data: { memberId, type: 'MANUAL_EARN', amount: 1000, comment: 'тест' },
      });
    }
  });

  afterAll(async () => {
    if (!db) return;
    // FK-безопасный порядок: сначала ссылки на лоты и членов, затем сами ряды.
    await db.auditLog.deleteMany({
      where: {
        OR: [{ entityId: { in: lotIds } }, { actorMemberId: { in: created.members } }],
      },
    });
    await db.bid.deleteMany({ where: { auctionId: { in: lotIds } } });
    await db.lootAward.deleteMany({ where: { auctionId: { in: lotIds } } });
    await db.dkpEntry.deleteMany({
      where: { OR: [{ auctionId: { in: lotIds } }, { memberId: { in: created.members } }] },
    });
    await db.auction.deleteMany({
      where: { lootDrop: { eventId: { in: created.events } } },
    });
    await db.lootDrop.deleteMany({ where: { eventId: { in: created.events } } });
    await db.event.deleteMany({ where: { id: { in: created.events } } });
    await db.eventType.deleteMany({ where: { id: { in: created.types } } });
    await db.item.deleteMany({ where: { id: { in: created.items } } });
    await db.member.deleteMany({ where: { id: { in: created.members } } });
    await db.$disconnect();
  });

  it('продление: РЛ ивента сдвигает окончание, рядовой без назначения РЛ получает 403', async () => {
    const lot = await makeLot();
    const before = lot.endsAt!;
    await expect(
      manage.extend(lot.id, { extendSec: 120, comment: 'причина' }, OUTSIDER),
    ).rejects.toThrow(/управляющий ивента/);
    expect((await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).endsAt?.getTime()).toBe(
      before.getTime(),
    );
    expect(await db.auditLog.count({ where: { entityId: lot.id } })).toBe(0);

    const result = await manage.extend(
      lot.id,
      { extendSec: 120, comment: 'нужно время' },
      RAID_LEAD,
    );
    expect(result.lot.endsAt).toBe(new Date(before.getTime() + 120_000).toISOString());
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'AUCTION_EXTEND', entityId: lot.id },
    });
    expect(audit.actorMemberId).toBe(raidLeadId);
    expect(audit.comment).toContain('нужно время');
  });

  it('отмена — только Глава/Админ: РЛ ивента получает 403, лот не меняется (#386)', async () => {
    const lot = await makeLot();
    await expect(manage.cancel(lot.id, { comment: 'причина' }, RAID_LEAD)).rejects.toThrow(
      /только Глава или Админ/,
    );
    expect((await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe('OPEN');
    expect(await db.auditLog.count({ where: { entityId: lot.id } })).toBe(0);
    // продление управляющему ивента по-прежнему доступно
    await expect(
      manage.extend(lot.id, { extendSec: 60, comment: 'нужно время' }, RAID_LEAD),
    ).resolves.toBeDefined();
  });

  it('отмена лота с ведущей ставкой снимает заморозку и не трогает журнал', async () => {
    const lot = await makeLot();
    await db.bid.create({
      data: { auctionId: lot.id, memberId: dpsId, amount: 900, fullCost: 900, markupPct: 0 },
    });
    await manage.cancel(lot.id, { comment: 'предмет передаём вне торгов' }, LEADER);
    expect((await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe(
      'CANCELLED',
    );
    expect(await db.dkpEntry.count({ where: { auctionId: lot.id } })).toBe(0);
    expect(await db.lootAward.count({ where: { auctionId: lot.id } })).toBe(0);
    // Заморозка снята: ставка на всю сумму баланса проходит через реальную проверку.
    const other = await makeLot();
    await expect(placeBid(other.id, dpsId, 1000)).resolves.toBeDefined();
    // Повтор отмены и любые действия с отменённым лотом — 409, аудит один.
    await expect(manage.cancel(lot.id, { comment: 'ещё раз' }, LEADER)).rejects.toThrow(
      /только действующий лот/,
    );
    await expect(manage.restart(lot.id, { comment: 'ещё раз' }, LEADER)).rejects.toThrow(
      /только действующий лот/,
    );
    await expect(
      manage.assignWinner(
        lot.id,
        { requestId: randomUUID(), winnerId: healerId, price: 10, comment: 'выдача' },
        LEADER,
      ),
    ).rejects.toThrow(/Отменённый лот не меняется/);
    expect(await db.auditLog.count({ where: { action: 'AUCTION_CANCEL', entityId: lot.id } })).toBe(
      1,
    );
  });

  it('перезапуск: ставки сняты, заморозка освобождена, длительность отсчитывается заново (#386)', async () => {
    const lot = await makeLot();
    const other = await makeLot();
    await db.bid.create({
      data: { auctionId: lot.id, memberId: dpsId, amount: 900, fullCost: 900, markupPct: 0 },
    });
    const before = await db.auction.findUniqueOrThrow({ where: { id: lot.id } });
    // 900 из 1000 заморожены ведущей ставкой — такая же ставка на другой лот не проходит
    await expect(placeBid(other.id, dpsId, 900)).rejects.toThrow(/Недостаточно доступного баланса/);

    const result = await manage.restart(lot.id, { comment: 'договорились переиграть' }, LEADER);
    const row = await db.auction.findUniqueOrThrow({ where: { id: lot.id } });
    // тот же лот и условия: создание прежнее, длительность — от перезапуска
    expect(row.createdAt).toEqual(before.createdAt);
    expect(row).toMatchObject({
      id: lot.id,
      status: 'OPEN',
      startPrice: before.startPrice,
      step: before.step,
      durationSec: before.durationSec,
      antiSnipeSec: before.antiSnipeSec,
      markupPct: before.markupPct,
      firstBidAt: null,
      roundStartedAt: expect.any(Date),
    });
    expect(row.endsAt!.getTime() - row.roundStartedAt!.getTime()).toBe(before.durationSec * 1000);
    expect(result.lot).toMatchObject({ status: 'OPEN', firstBidAt: null });
    expect(result.winner).toBeNull();
    expect(await db.bid.count({ where: { auctionId: lot.id } })).toBe(0);
    expect(await db.lootAward.count({ where: { auctionId: lot.id } })).toBe(0);
    expect(await db.dkpEntry.count({ where: { auctionId: lot.id } })).toBe(0);
    // Заморозка освобождена: та же ставка на другой лот теперь проходит (осталось 100).
    await expect(placeBid(other.id, dpsId, 900)).resolves.toBeDefined();
    // Следующая ставка — как первая: от стартовой цены, ниже не принимается.
    await expect(placeBid(lot.id, dpsId, 99)).rejects.toThrow(/Минимальная ставка — 100/);
    const first = await placeBid(lot.id, dpsId, 100);
    expect(first.bid.fullCost).toBe(100);
    expect(first.endsAt).toBe(row.endsAt!.toISOString()); // вне окна анти-снайпа окончание не сдвинуто
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'AUCTION_RESTART', entityId: lot.id },
    });
    expect(audit.actorMemberId).toBe(leaderId);
    expect(audit.comment).toBe(
      `Лот «${itemName}» начат заново: снято ставок 1, ведущая — ${nicknames[dpsId]} (900 ДКП); ` +
        'длинный лот 86400 сек от перезапуска. Причина: договорились переиграть',
    );
  });

  it('перезапуск живой раздачи: ожидание первой ставки идёт от начала раунда, а не от создания', async () => {
    const fiveMinutesAgo = new Date(Date.now() - 300_000);
    const lot = await makeLiveLot({ createdAt: fiveMinutesAgo, noBidTimeoutSec: 120 });
    await db.bid.create({
      data: { auctionId: lot.id, memberId: dpsId, amount: 100, fullCost: 100, markupPct: 0 },
    });

    const result = await manage.restart(lot.id, { comment: 'переигрываем' }, LEADER);
    const row = await db.auction.findUniqueOrThrow({ where: { id: lot.id } });
    expect(row.createdAt).toEqual(fiveMinutesAgo);
    expect(row).toMatchObject({ status: 'OPEN', firstBidAt: null, endsAt: null });
    expect(result.lot).toMatchObject({
      status: 'OPEN',
      firstBidAt: null,
      endsAt: null,
      createdAt: fiveMinutesAgo.toISOString(),
    });
    expect(await db.bid.count({ where: { auctionId: lot.id } })).toBe(0);
    // Создание + тайм-аут давно позади, а лот не закрыт: свипер считает ожидание от перезапуска.
    expect(await closer.closeExpiredLot(lot.id)).toMatchObject({ closed: false, skipped: true });
    expect((await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe('OPEN');
    // Когда ожидание нового раунда выходит — закрывается без ставок и без победителя.
    const afterTimeout = new AuctionCloseService(
      db as unknown as CloseDb,
      () => new Date(row.roundStartedAt!.getTime() + 120_000),
      0,
    );
    expect(await afterTimeout.closeExpiredLot(lot.id)).toMatchObject({
      closed: true,
      winner: null,
    });
    expect((await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe('CLOSED');
    await expect(placeBid(lot.id, dpsId, 100)).rejects.toThrow(/Лот не принимает ставки/);
  });

  it('перезапуск — только Глава/Админ: ставки и таймеры на месте, аудита нет', async () => {
    const lot = await makeLot();
    await db.bid.create({
      data: { auctionId: lot.id, memberId: dpsId, amount: 100, fullCost: 100, markupPct: 0 },
    });
    const before = await db.auction.findUniqueOrThrow({ where: { id: lot.id } });
    for (const actor of [RAID_LEAD, OUTSIDER]) {
      await expect(manage.restart(lot.id, { comment: 'причина' }, actor)).rejects.toThrow(
        /только Глава или Админ/,
      );
    }
    expect(await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).toEqual(before);
    expect(await db.bid.count({ where: { auctionId: lot.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: lot.id } })).toBe(0);
  });

  it('гонка перезапуска со ставкой: ставка либо снята, либо принята в новом раунде', async () => {
    const lot = await makeLot({ endsAt: new Date(Date.now() + 3_600_000) });
    let removed = 0;
    let accepted = 0;
    for (let round = 0; round < 6; round += 1) {
      // прежний раунд со ставкой — и одновременно с перезапуском приходит новая:
      // 105 корректна и как перебитие 100, и как первая ставка нового раунда (старт 100)
      await db.bid.deleteMany({ where: { auctionId: lot.id } });
      await db.bid.create({
        data: { auctionId: lot.id, memberId: dpsId, amount: 100, fullCost: 100, markupPct: 0 },
      });
      const [restartResult, bidResult] = await Promise.allSettled([
        manage.restart(lot.id, { comment: 'переигрываем' }, LEADER),
        placeBid(lot.id, healerId, 105),
      ]);
      expect(restartResult.status).toBe('fulfilled');
      const row = await db.auction.findUniqueOrThrow({ where: { id: lot.id } });
      const bids = await db.bid.findMany({ where: { auctionId: lot.id } });
      expect(row.status).toBe('OPEN');
      // Ставок нет ↔ таймер не запущен; выжившая ставка — единственная и запускает таймер.
      expect(row.firstBidAt === null).toBe(bids.length === 0);
      if (bidResult.status === 'rejected') expect(bids).toHaveLength(0);
      if (bids.length > 0) {
        expect(bids).toHaveLength(1);
        expect(bids[0]).toMatchObject({ memberId: healerId, amount: 105, fullCost: 158 });
        expect(row.endsAt!.getTime()).toBeGreaterThan(Date.now());
        accepted += 1;
      } else {
        expect(row.endsAt!.getTime() - row.roundStartedAt!.getTime()).toBe(86_400_000);
        removed += 1;
      }
      // Ни снятая перезапуском, ни отклонённая ставка не оставляет списаний.
      expect(await db.dkpEntry.count({ where: { auctionId: lot.id } })).toBe(0);
    }
    expect(removed + accepted).toBe(6);
    expect(
      await db.auditLog.count({ where: { action: 'AUCTION_RESTART', entityId: lot.id } }),
    ).toBe(6);
  });

  it('гонка отмены со ставкой: лот отменён ровно одним действием, журнал не тронут', async () => {
    for (let round = 0; round < 4; round += 1) {
      const lot = await makeLot();
      const [cancelResult] = await Promise.allSettled([
        manage.cancel(lot.id, { comment: 'останавливаем' }, LEADER),
        placeBid(lot.id, dpsId, 100),
      ]);
      expect(cancelResult.status).toBe('fulfilled');
      const row = await db.auction.findUniqueOrThrow({ where: { id: lot.id } });
      // Ставка успела до отмены — осталась в истории отменённого лота; нет — отклонена.
      expect(row.status).toBe('CANCELLED');
      expect([0, 1]).toContain(await db.bid.count({ where: { auctionId: lot.id } }));
      expect(await db.dkpEntry.count({ where: { auctionId: lot.id } })).toBe(0);
      expect(await db.lootAward.count({ where: { auctionId: lot.id } })).toBe(0);
      expect(
        await db.auditLog.count({ where: { action: 'AUCTION_CANCEL', entityId: lot.id } }),
      ).toBe(1);
    }
  });

  it('гонка перезапуска с обработчиком закрытия: лот либо перезапущен, либо закрыт — не наполовину', async () => {
    const now = Date.now();
    // Часы перезапуска: торги ещё идут. Часы обработчика: уже истекли.
    const restarting = new AuctionManageService(db as unknown as ManageDb, () => new Date(now));
    const closing = new AuctionCloseService(db as unknown as CloseDb, () => new Date(now + 500), 0);
    let restarted = 0;
    let closed = 0;
    for (let round = 0; round < 6; round += 1) {
      const lot = await makeLot({ endsAt: new Date(now + 250) });
      await db.bid.create({
        data: { auctionId: lot.id, memberId: dpsId, amount: 100, fullCost: 100, markupPct: 0 },
      });
      // Чередуем фору обработчика, чтобы пройти оба порядка фиксации: в нечётных
      // раундах он стартует на 120 мс раньше перезапуска и успевает закрыть лот.
      const closingLot = closing.closeExpiredLot(lot.id);
      if (round % 2 === 1) await new Promise((resolve) => setTimeout(resolve, 120));
      const [restartResult, closeResult] = await Promise.allSettled([
        restarting.restart(lot.id, { comment: 'переигрываем' }, LEADER),
        closingLot,
      ]);
      expect(closeResult.status).toBe('fulfilled');
      if (closeResult.status !== 'fulfilled') throw new Error('Обработчик закрытия не выполнился');
      const row = await db.auction.findUniqueOrThrow({ where: { id: lot.id } });
      const awards = await db.lootAward.count({ where: { auctionId: lot.id } });
      const entries = await db.dkpEntry.count({ where: { auctionId: lot.id } });
      if (restartResult.status === 'fulfilled') {
        // перезапуск ушёл первым: обработчик перечитал окончание и отступил
        expect(closeResult.value).toMatchObject({ closed: false, skipped: true });
        expect(row).toMatchObject({ status: 'OPEN', firstBidAt: null });
        expect(row.endsAt!.getTime()).toBe(now + 86_400_000);
        expect(await db.bid.count({ where: { auctionId: lot.id } })).toBe(0);
        restarted += 1;
      } else {
        // закрытие ушло первым: перезапуск перечитал статус и отказал; со ставкой
        // закрытый лот ждёт выдачи (#388)
        expect(closeResult.value).toMatchObject({ closed: true, skipped: false });
        expect(row.status).toBe('PENDING_HANDOFF');
        expect(await db.bid.count({ where: { auctionId: lot.id } })).toBe(1);
        closed += 1;
      }
      expect(awards).toBe(row.status === 'CLOSED' || row.status === 'PENDING_HANDOFF' ? 1 : 0);
      expect(entries).toBe(row.status === 'CLOSED' || row.status === 'PENDING_HANDOFF' ? 1 : 0);
      expect(
        await db.auditLog.count({ where: { action: 'AUCTION_RESTART', entityId: lot.id } }),
      ).toBe(row.status === 'OPEN' ? 1 : 0);
    }
    expect([restarted, closed]).toEqual([3, 3]);
  });

  it('сбой аудита откатывает перезапуск целиком: ставки и таймеры на месте', async () => {
    const lot = await makeLot();
    await db.bid.create({
      data: { auctionId: lot.id, memberId: dpsId, amount: 100, fullCost: 100, markupPct: 0 },
    });
    const broken = new AuctionManageService(failingAuditDb() as unknown as ManageDb);
    await expect(broken.restart(lot.id, { comment: 'переигрываем' }, LEADER)).rejects.toThrow(
      'injected failure',
    );
    const row = await db.auction.findUniqueOrThrow({ where: { id: lot.id } });
    expect(row).toMatchObject({ status: 'OPEN', firstBidAt: null, roundStartedAt: null });
    expect(row.endsAt).toEqual(lot.endsAt);
    expect(await db.bid.count({ where: { auctionId: lot.id } })).toBe(1);
  });

  it('досрочное завершение: ровно одна выдача и одно списание при параллельных вызовах', async () => {
    const lot = await makeLot();
    await db.bid.create({
      data: { auctionId: lot.id, memberId: dpsId, amount: 100, fullCost: 100, markupPct: 0 },
    });
    const results = await Promise.allSettled([
      manage.closeEarly(lot.id, { comment: 'первый' }, LEADER),
      manage.closeEarly(lot.id, { comment: 'второй' }, LEADER),
    ]);
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    // с победителем лот ждёт выдачи предмета (#388)
    expect((await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe(
      'PENDING_HANDOFF',
    );
    expect(await db.lootAward.count({ where: { auctionId: lot.id } })).toBe(1);
    expect(await db.dkpEntry.count({ where: { auctionId: lot.id } })).toBe(1);
    expect(
      await db.auditLog.count({ where: { action: 'AUCTION_CLOSE_EARLY', entityId: lot.id } }),
    ).toBe(1);
  });

  it('гонка ставки с ручным назначением: ставка либо успевает, либо отклоняется — выдача одна', async () => {
    const lot = await makeLot();
    await db.bid.create({
      data: { auctionId: lot.id, memberId: dpsId, amount: 100, fullCost: 100, markupPct: 0 },
    });
    const [awardResult, bidResult] = await Promise.allSettled([
      manage.assignWinner(
        lot.id,
        { requestId: randomUUID(), winnerId: healerId, price: 40, comment: 'решение главы' },
        LEADER,
      ),
      db.bid.create({
        data: { auctionId: lot.id, memberId: healerId, amount: 105, fullCost: 158, markupPct: 50 },
      }),
    ]);
    expect(awardResult.status).toBe('fulfilled');
    const row = await db.auction.findUniqueOrThrow({ where: { id: lot.id } });
    expect(row.status).toBe('PENDING_HANDOFF');
    expect(await db.lootAward.count({ where: { auctionId: lot.id } })).toBe(1);
    // Ручное назначение отменяет путь автосписания: тратится только цена главы.
    const entries = await db.dkpEntry.findMany({ where: { auctionId: lot.id } });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ memberId: healerId, amount: -40 });
    // Ставка либо принята до остановки торгов (история остаётся), либо отклонена.
    const accepted = await db.bid.count({ where: { auctionId: lot.id, amount: 105 } });
    if (bidResult.status === 'fulfilled') expect(accepted).toBe(1);
    else expect(accepted).toBe(0);
  });

  it('смена победителя завершённого лота: возврат прежнему и списание с нового сходятся', async () => {
    const lot = await makeLot({ endsAt: new Date(Date.now() - 1000) });
    // Хил («чужой») выигрывает 150 → списано 225 с наценкой.
    await db.bid.create({
      data: { auctionId: lot.id, memberId: dpsId, amount: 100, fullCost: 100, markupPct: 0 },
    });
    await db.bid.create({
      data: { auctionId: lot.id, memberId: healerId, amount: 150, fullCost: 225, markupPct: 50 },
    });
    await closer.closeExpiredLot(lot.id);
    expect(await balanceOf(healerId)).toBe(1000 - 225);
    expect((await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe(
      'PENDING_HANDOFF',
    );

    const result = await manage.assignWinner(
      lot.id,
      { requestId: randomUUID(), winnerId: dpsId, price: 120, comment: 'перераспределение' },
      LEADER,
    );
    expect(result.refund).toMatchObject({ memberId: healerId, amount: 225 });
    expect(await balanceOf(healerId)).toBe(1000); // возврат полностью
    expect(await balanceOf(dpsId)).toBe(1000 - 120);
    const award = await db.lootAward.findUniqueOrThrow({ where: { auctionId: lot.id } });
    expect(award).toMatchObject({ winnerId: dpsId, finalPrice: 120, markupPct: 0 });
    // новый получатель ждёт выдачи, отметка о передаче пуста (#388)
    expect(award).toMatchObject({
      handedOffAt: null,
      handedOffById: null,
      handedOffByAdmin: false,
    });
    expect((await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe(
      'PENDING_HANDOFF',
    );
    const entries = await db.dkpEntry.findMany({
      where: { auctionId: lot.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(entries.map((e) => [e.memberId, e.amount])).toEqual([
      [healerId, -225], // автосписание при закрытии
      [healerId, 225], // возврат прежнему
      [dpsId, -120], // цена нового победителя
    ]);
  });

  it('повтор назначения с тем же requestId — без новых записей и аудита', async () => {
    const lot = await makeLot();
    const body = {
      requestId: randomUUID(),
      winnerId: dpsId,
      price: 70,
      comment: 'выдача',
    };
    await manage.assignWinner(lot.id, body, LEADER);
    const again = await manage.assignWinner(lot.id, body, LEADER);
    expect(again.repeated).toBe(true);
    expect(await db.dkpEntry.count({ where: { auctionId: lot.id } })).toBe(1);
    expect(await db.lootAward.count({ where: { auctionId: lot.id } })).toBe(1);
    expect(
      await db.auditLog.count({ where: { action: 'AUCTION_ASSIGN_WINNER', entityId: lot.id } }),
    ).toBe(1);
  });

  it('назначение в минус допустимо: цена списывается без проверки баланса', async () => {
    const lot = await makeLot();
    const result = await manage.assignWinner(
      lot.id,
      { requestId: randomUUID(), winnerId: outsiderId, price: 5000, comment: 'долг допустим' },
      LEADER,
    );
    expect(result.winner).toMatchObject({ finalPrice: 5000 });
    expect(await balanceOf(outsiderId)).toBe(-5000);
  });

  it('сбой аудита откатывает назначение, записи журнала и статус целиком', async () => {
    const lot = await makeLot();
    const broken = new AuctionManageService(failingAuditDb() as unknown as ManageDb);
    await expect(
      broken.assignWinner(
        lot.id,
        { requestId: randomUUID(), winnerId: dpsId, price: 50, comment: 'причина' },
        LEADER,
      ),
    ).rejects.toThrow('injected failure');
    expect((await db.auction.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe('OPEN');
    expect(await db.lootAward.count({ where: { auctionId: lot.id } })).toBe(0);
    expect(await db.dkpEntry.count({ where: { auctionId: lot.id } })).toBe(0);
    expect(await balanceOf(dpsId)).toBe(1000);
  });
});
