import type { AuctionEventsPort } from '../realtime/auction-events';
import { AuctionCloseService, type CloseDb } from './auction-close.service';

/**
 * Юнит-тесты закрытия лотов (issue #95) на поддельной БД:
 * выдача и списание атомарны, пустой лот — без победителя и расхода,
 * повторное закрытие не создаёт дубликатов.
 */

interface FakeBid {
  id: string;
  memberId: string;
  amount: number;
  fullCost: number;
  markupPct: number;
  discountPct?: number;
  member: { nickname: string };
}

interface FakeAuction {
  id: string;
  status: string;
  timerFromFirstBid: boolean;
  noBidTimeoutSec: number | null;
  firstBidAt: Date | null;
  endsAt: Date | null;
  /** Начало раунда после перезапуска (#386); отсутствует — раунд первый. */
  roundStartedAt?: Date | null;
  createdAt: Date;
  lootDrop: { item: { name: string } };
  bids: FakeBid[];
}

function makeDb(auctions: FakeAuction[]) {
  const store = new Map(auctions.map((a) => [a.id, a]));
  const created = { awards: [] as unknown[], entries: [] as unknown[], audits: [] as unknown[] };
  const db = {
    auction: {
      findUnique: async ({ where: { id } }: { where: { id: string } }) => store.get(id) ?? null,
      findMany: async ({ where: { status } }: { where: { status: string } }) =>
        [...store.values()].filter((a) => a.status === status),
      update: async ({
        where: { id },
        data,
      }: {
        where: { id: string };
        data: { status: 'CLOSED' | 'PENDING_HANDOFF' };
      }) => {
        Object.assign(store.get(id)!, data);
      },
    },
    lootAward: {
      create: async ({ data }: { data: unknown }) => {
        created.awards.push(data);
      },
    },
    dkpEntry: {
      create: async ({ data }: { data: unknown }) => {
        created.entries.push(data);
      },
    },
    auditLog: {
      create: async ({ data }: { data: unknown }) => {
        created.audits.push(data);
      },
    },
    $transaction: <R>(work: (tx: unknown) => Promise<R>): Promise<R> => work(db),
  } as unknown as CloseDb;
  return { db, created, store };
}

const NOW = new Date('2026-11-09T21:00:00Z');
const service = (db: CloseDb) => new AuctionCloseService(db, () => NOW, 0);

function longLot(overrides: Partial<FakeAuction> = {}): FakeAuction {
  return {
    id: 'lot-1',
    status: 'OPEN',
    timerFromFirstBid: false,
    noBidTimeoutSec: null,
    firstBidAt: null,
    endsAt: new Date(NOW.getTime() - 1000), // истёк
    createdAt: new Date(NOW.getTime() - 86_400_000),
    lootDrop: { item: { name: 'Меч' } },
    bids: [],
    ...overrides,
  };
}

describe('AuctionCloseService (issue #95)', () => {
  it('истёкший лот со ставками: выдача победителю, списание fullCost и системный аудит', async () => {
    const { db, created, store } = makeDb([
      longLot({
        bids: [
          {
            id: 'b1',
            memberId: 'm1',
            amount: 100,
            fullCost: 100,
            markupPct: 0,
            discountPct: 0,
            member: { nickname: 'ДД' },
          },
          {
            id: 'b2',
            memberId: 'm2',
            amount: 150,
            fullCost: 225,
            markupPct: 50,
            discountPct: 0,
            member: { nickname: 'Хил' },
          },
        ],
      }),
    ]);
    const result = await service(db).closeExpiredLot('lot-1');
    // Победитель определён, предмет ещё не передан: лот ждёт выдачи (#388).
    expect(result).toEqual({
      closed: true,
      skipped: false,
      winner: {
        memberId: 'm2',
        memberName: 'Хил',
        finalPrice: 225,
        markupPct: 50,
        discountPct: 0,
        handedOffAt: null,
        handedOffBy: null,
      },
    });
    expect(store.get('lot-1')!.status).toBe('PENDING_HANDOFF');
    expect(created.awards).toEqual([
      { auctionId: 'lot-1', winnerId: 'm2', finalPrice: 225, markupPct: 50, discountPct: 0 },
    ]);
    expect(created.entries).toEqual([
      {
        requestId: 'auction-close:lot-1',
        memberId: 'm2',
        type: 'AUCTION_SPEND',
        amount: -225,
        auctionId: 'lot-1',
        comment: 'Трата на аукционе: «Меч» за 225 (с наценкой 50%)',
      },
    ]);
    expect(created.audits).toHaveLength(1);
    expect(created.audits[0]).toMatchObject({
      actorMemberId: null,
      action: 'AUCTION_CLOSE',
      entityType: 'Auction',
      entityId: 'lot-1',
      comment:
        'Торги лота «Меч» окончены: победитель Хил, списано 225 ДКП (с наценкой 50%); предмет ожидает выдачи',
    });
  });

  it('победа со скидкой за предпочитаемый предмет: списание и комментарий (#101)', async () => {
    const { db, created } = makeDb([
      longLot({
        bids: [
          {
            id: 'b1',
            memberId: 'm1',
            amount: 100,
            fullCost: 90,
            markupPct: 0,
            discountPct: 10,
            member: { nickname: 'ДД' },
          },
        ],
      }),
    ]);
    const result = await service(db).closeExpiredLot('lot-1');
    expect(result.winner).toEqual({
      memberId: 'm1',
      memberName: 'ДД',
      finalPrice: 90,
      markupPct: 0,
      discountPct: 10,
      handedOffAt: null,
      handedOffBy: null,
    });
    expect(created.awards).toEqual([
      { auctionId: 'lot-1', winnerId: 'm1', finalPrice: 90, markupPct: 0, discountPct: 10 },
    ]);
    expect(created.entries[0]).toMatchObject({
      amount: -90,
      comment: 'Трата на аукционе: «Меч» за 90 (со скидкой 10%)',
    });
  });

  it('лот без ставок: закрыт без победителя и расхода — ожидания выдачи нет (#388)', async () => {
    const { db, created, store } = makeDb([longLot()]);
    const result = await service(db).closeExpiredLot('lot-1');
    expect(result).toEqual({ closed: true, skipped: false, winner: null });
    expect(store.get('lot-1')!.status).toBe('CLOSED');
    expect(created.awards).toHaveLength(0);
    expect(created.entries).toHaveLength(0);
    expect((created.audits[0] as { comment: string }).comment).toContain('без ставок');
  });

  it('неистёкший и уже закрытый лот не трогаем', async () => {
    const { db, created, store } = makeDb([
      longLot({ id: 'future', endsAt: new Date(NOW.getTime() + 60_000) }),
      longLot({ id: 'closed', status: 'CLOSED' }),
    ]);
    const svc = service(db);
    expect(await svc.closeExpiredLot('future')).toMatchObject({ closed: false, skipped: true });
    expect(await svc.closeExpiredLot('closed')).toMatchObject({ closed: false, skipped: true });
    expect(created.awards).toHaveLength(0);
    expect(created.entries).toHaveLength(0);
    expect(store.get('future')!.status).toBe('OPEN');
  });

  it('повторное закрытие идемпотентно: дубликатов выдачи, списания и аудита нет', async () => {
    const { db, created } = makeDb([
      longLot({
        bids: [
          {
            id: 'b1',
            memberId: 'm1',
            amount: 100,
            fullCost: 100,
            markupPct: 0,
            member: { nickname: 'ДД' },
          },
        ],
      }),
    ]);
    const svc = service(db);
    await svc.closeExpiredLot('lot-1');
    const again = await svc.closeExpiredLot('lot-1');
    expect(again).toMatchObject({ closed: false, skipped: true });
    expect(created.awards).toHaveLength(1);
    expect(created.entries).toHaveLength(1);
    expect(created.audits).toHaveLength(1);
  });

  it('свипер закрывает только истёкшие лоты, включая живую раздачу без ставок', async () => {
    const { db, created } = makeDb([
      longLot({ id: 'expired-long' }),
      longLot({ id: 'future-long', endsAt: new Date(NOW.getTime() + 60_000) }),
      longLot({
        id: 'live-no-bids',
        timerFromFirstBid: true,
        noBidTimeoutSec: 120,
        endsAt: null,
        createdAt: new Date(NOW.getTime() - 121_000),
      }),
      longLot({
        id: 'live-waiting',
        timerFromFirstBid: true,
        noBidTimeoutSec: 120,
        endsAt: null,
        createdAt: new Date(NOW.getTime() - 60_000),
      }),
    ]);
    const closedCount = await service(db).closeDue();
    expect(closedCount).toBe(2);
    const statuses = new Map(
      (await db.auction.findMany({ where: { status: 'OPEN' } })).map((l) => [l.id, true]),
    );
    expect(statuses.has('future-long')).toBe(true);
    expect(statuses.has('live-waiting')).toBe(true);
    expect(created.audits).toHaveLength(2);
  });

  it('перезапущенная живая раздача без ставок закрывается по тайм-ауту от начала раунда, а не от создания (#386)', async () => {
    const longAgo = new Date(NOW.getTime() - 10 * 60_000);
    const { db, created } = makeDb([
      longLot({
        id: 'restarted-fresh',
        timerFromFirstBid: true,
        noBidTimeoutSec: 120,
        endsAt: null,
        createdAt: longAgo,
        roundStartedAt: new Date(NOW.getTime() - 119_000),
      }),
      longLot({
        id: 'restarted-waited-out',
        timerFromFirstBid: true,
        noBidTimeoutSec: 120,
        endsAt: null,
        createdAt: longAgo,
        roundStartedAt: new Date(NOW.getTime() - 120_000),
      }),
    ]);
    const closedCount = await service(db).closeDue();
    // Оба созданы задолго до тайм-аута: закрывается только тот, у кого вышло ожидание нового раунда.
    expect(closedCount).toBe(1);
    const open = await db.auction.findMany({ where: { status: 'OPEN' } });
    expect(open.map((lot) => lot.id)).toEqual(['restarted-fresh']);
    expect(created.audits).toHaveLength(1);
  });

  it('сбой одного лота не мешает закрыть остальные', async () => {
    const { db, created } = makeDb([longLot({ id: 'bad' }), longLot({ id: 'good' })]);
    const inner = db.auction.findUnique;
    db.auction.findUnique = async (args) => {
      if (args.where.id === 'bad') throw new Error('db down');
      return inner(args);
    };
    const closedCount = await service(db).closeDue();
    expect(closedCount).toBe(1);
    expect(created.audits).toHaveLength(1);
  });
});

describe('AuctionCloseService: событие realtime (issue #97)', () => {
  it('закрытие отправляет lotClosed с победителем, повторный проход молчит', async () => {
    const events: AuctionEventsPort = {
      lotCreated: jest.fn(),
      bidPlaced: jest.fn(),
      bidsRemoved: jest.fn(),
      lotUpdated: jest.fn(),
      lotRestarted: jest.fn(),
      lotClosed: jest.fn(),
      userAccessRevoked: jest.fn(),
    };
    const { db } = makeDb([
      longLot({
        bids: [
          {
            id: 'b1',
            memberId: 'm1',
            amount: 100,
            fullCost: 100,
            markupPct: 0,
            member: { nickname: 'ДД' },
          },
        ],
      }),
    ]);
    const svc = new AuctionCloseService(db, () => NOW, 0, events);

    await svc.closeExpiredLot('lot-1');
    expect(events.lotClosed).toHaveBeenCalledTimes(1);
    expect(events.lotClosed).toHaveBeenCalledWith(
      'lot-1',
      expect.objectContaining({ memberName: 'ДД', finalPrice: 100 }),
      'EXPIRED',
    );

    // уже закрыт (skipped) — события нет
    await svc.closeExpiredLot('lot-1');
    expect(events.lotClosed).toHaveBeenCalledTimes(1);
  });
});
