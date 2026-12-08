import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { ItemTargetRole } from '@dkp/shared';
import type { AuctionEventsPort } from '../realtime/auction-events';
import { BidsService, type BidsDb, type BidsTx } from './bids.service';

const NOW = new Date('2026-11-09T20:00:00Z');
const ACTOR = { memberId: 'm-1', isAdmin: false };
/** Лот создан за день до ставки — снимки роли/предпочтения берутся на этот момент. */
const LOT_CREATED_AT = new Date('2026-11-08T20:00:00Z');

interface AuctionSeed {
  id: string;
  status: string;
  startPrice: number;
  step: number;
  timerFromFirstBid: boolean;
  durationSec: number;
  antiSnipeSec: number;
  antiSnipeExtendSec: number;
  markupPct: number;
  discountPct?: number;
  targetRoles: ItemTargetRole[];
  firstBidAt: Date | null;
  endsAt: Date | null;
  createdAt?: Date;
  itemName?: string;
  itemId?: string;
}

const LIVE_LOT: AuctionSeed = {
  id: 'a-1',
  status: 'OPEN',
  startPrice: 100,
  step: 5,
  timerFromFirstBid: true,
  durationSec: 90,
  antiSnipeSec: 30,
  antiSnipeExtendSec: 10,
  markupPct: 50,
  discountPct: 10,
  targetRoles: ['DPS'],
  firstBidAt: null,
  endsAt: null,
  createdAt: LOT_CREATED_AT,
  itemName: 'Клинок рассвета',
  itemId: 'item-1',
};

interface BidSeed {
  auctionId: string;
  memberId: string;
  amount: number;
  fullCost: number;
  markupPct?: number;
  discountPct?: number;
}

/** Игрок со снимками для цены лота (решение 18); без них — null. */
interface MemberSeed {
  id: string;
  nickname: string;
  combatRole: 'DPS' | 'HEALER' | 'TANK' | null;
  prevCombatRole?: 'DPS' | 'HEALER' | 'TANK' | null;
  combatRoleChangedAt?: Date | null;
  preferredItemId?: string | null;
  prevPreferredItemId?: string | null;
  preferredItemChangedAt?: Date | null;
  preferredArchbossItemId?: string | null;
  prevPreferredArchbossItemId?: string | null;
  preferredArchbossItemChangedAt?: Date | null;
}

function makeDb(options: {
  auctions?: AuctionSeed[];
  bids?: BidSeed[];
  members?: MemberSeed[];
  dkp?: Record<string, number>;
}) {
  const auctions = (options.auctions ?? [LIVE_LOT]).map((seed) => ({ ...seed }));
  const bids: Array<Record<string, unknown>> = [];
  let bidSeq = 0;
  for (const seed of options.bids ?? []) {
    bids.push({
      id: `b-${++bidSeq}`,
      markupPct: 0,
      discountPct: 0,
      createdAt: new Date(NOW.getTime() + bidSeq * 1000),
      ...seed,
    });
  }
  const members: Array<Required<MemberSeed>> = (
    options.members ?? [
      { id: 'm-1', nickname: 'Воин', combatRole: 'DPS' as const },
      { id: 'm-2', nickname: 'Целитель', combatRole: 'HEALER' as const },
    ]
  ).map((seed) => ({
    prevCombatRole: null,
    combatRoleChangedAt: null,
    preferredItemId: null,
    prevPreferredItemId: null,
    preferredItemChangedAt: null,
    preferredArchbossItemId: null,
    prevPreferredArchbossItemId: null,
    preferredArchbossItemChangedAt: null,
    ...seed,
  }));
  const dkp = options.dkp ?? { 'm-1': 1000 };
  const audit: Array<Record<string, unknown>> = [];

  const tx: BidsTx = {
    $queryRaw: async () => [],
    auction: {
      findUnique: async ({ where }) => {
        const found = auctions.find((row) => row.id === where.id);
        if (!found) return null;
        return {
          ...found,
          createdAt: found.createdAt ?? LOT_CREATED_AT,
          lootDrop: {
            itemId: found.itemId ?? 'item-1',
            item: { name: found.itemName ?? 'Предмет' },
          },
        } as never;
      },
      findMany: async ({ where }) =>
        auctions
          .filter((row) => row.status === where.status && row.id !== where.id.not)
          .map(
            (row) =>
              ({
                ...row,
                bids: bids.filter((bid) => bid.auctionId === row.id),
              }) as never,
          ),
      update: async ({ where, data }) => {
        const found = auctions.find((row) => row.id === where.id)!;
        Object.assign(found, data);
        return found;
      },
    },
    bid: {
      findMany: async ({ where }) =>
        bids
          .filter((bid) => bid.auctionId === where.auctionId)
          .map(
            (bid) =>
              ({
                ...bid,
                member: members.find((member) => member.id === bid.memberId)!,
              }) as never,
          ),
      create: async ({ data }) => {
        const created = {
          id: `b-${++bidSeq}`,
          createdAt: NOW,
          ...data,
        };
        bids.push(created);
        return created as never;
      },
    },
    member: {
      findUnique: async ({ where }) => members.find((member) => member.id === where.id) ?? null,
    },
    dkpEntry: {
      findMany: async ({ where }) => [{ amount: dkp[where.memberId] ?? 0 }],
    },
    auditLog: {
      create: async ({ data }) => {
        audit.push(data);
      },
    },
  };
  const db: BidsDb = {
    ...tx,
    $transaction: async (work) => work(tx),
  };
  return { db, tx, auctions, bids, audit };
}

const service = (db: BidsDb) => new BidsService(db, () => NOW);

describe('BidsService (issue #94)', () => {
  it('проверяет окончание торгов по времени после ожидания блокировки лота', async () => {
    const { db, tx, bids, audit } = makeDb({
      auctions: [
        {
          ...LIVE_LOT,
          timerFromFirstBid: false,
          endsAt: new Date('2026-11-09T20:00:01Z'),
        },
      ],
    });
    let now = NOW;
    tx.$queryRaw = async () => {
      now = new Date('2026-11-09T20:00:02Z');
      return [];
    };
    const queued = new BidsService(db, () => now);
    await expect(queued.place('a-1', { amount: 100 }, ACTOR)).rejects.toThrow(
      'Торги по лоту завершены',
    );
    expect(bids).toHaveLength(0);
    expect(audit).toHaveLength(0);
  });
  it('первая ставка живой раздачи запускает таймер и пишет аудит', async () => {
    const { db, auctions, bids, audit } = makeDb({});
    const result = await service(db).place('a-1', { amount: 100 }, ACTOR);
    expect(result.bid).toMatchObject({ amount: 100, fullCost: 100, markupPct: 0 });
    expect(result.endsAt).toBe(new Date(NOW.getTime() + 90_000).toISOString());
    expect(auctions[0]).toMatchObject({ firstBidAt: NOW });
    expect(bids).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'AUCTION_BID',
      entityType: 'Auction',
      entityId: 'a-1',
      actorMemberId: 'm-1',
    });
    expect(String(audit[0]!.comment)).toContain('Ставка 100 на лот «Клинок рассвета»');
  });

  it('следующая ставка — не ниже текущей плюс шаг', async () => {
    const { db } = makeDb({
      bids: [{ auctionId: 'a-1', memberId: 'm-2', amount: 100, fullCost: 100 }],
    });
    await expect(service(db).place('a-1', { amount: 104 }, ACTOR)).rejects.toThrow(
      BadRequestException,
    );
    await expect(service(db).place('a-1', { amount: 105 }, ACTOR)).resolves.toMatchObject({
      bid: { amount: 105 },
    });
  });

  it('отклонённая ставка не оставляет ни записи, ни аудита, ни сдвига таймера', async () => {
    const { db, auctions, bids, audit } = makeDb({});
    await expect(service(db).place('a-1', { amount: 99 }, ACTOR)).rejects.toThrow(
      BadRequestException,
    );
    expect(bids).toHaveLength(0);
    expect(audit).toHaveLength(0);
    expect(auctions[0]!.firstBidAt).toBeNull();
  });

  it('закрытый, ожидающий выдачи и отменённый лот ставок не принимает — 409', async () => {
    // Ожидающий выдачи лот (#388): победитель и цена зафиксированы, ставки прекращены.
    for (const status of ['CLOSED', 'PENDING_HANDOFF', 'CANCELLED']) {
      const { db, bids, audit } = makeDb({ auctions: [{ ...LIVE_LOT, status }] });
      await expect(service(db).place('a-1', { amount: 100 }, ACTOR)).rejects.toThrow(
        ConflictException,
      );
      expect(bids).toHaveLength(0);
      expect(audit).toHaveLength(0);
    }
  });

  it('длинный лот после истечения таймера ставку не принимает — 409', async () => {
    const { db } = makeDb({
      auctions: [
        {
          ...LIVE_LOT,
          timerFromFirstBid: false,
          endsAt: new Date(NOW.getTime() - 1000),
        },
      ],
    });
    await expect(service(db).place('a-1', { amount: 100 }, ACTOR)).rejects.toThrow(
      ConflictException,
    );
  });

  it('анти-снайп: ставка на границе окна оставляет ровно 10 секунд от ставки', async () => {
    const endsAt = new Date(NOW.getTime() + 30_000); // ровно граница окна 30 сек
    const { db, auctions } = makeDb({
      auctions: [{ ...LIVE_LOT, timerFromFirstBid: false, endsAt }],
    });
    const result = await service(db).place('a-1', { amount: 100 }, ACTOR);
    const resetDeadline = new Date(NOW.getTime() + 10_000);
    expect(result.endsAt).toBe(resetDeadline.toISOString());
    expect(auctions[0]!.endsAt).toEqual(resetDeadline);
  });

  it('вне окна анти-снайпа окончание не меняется', async () => {
    const endsAt = new Date(NOW.getTime() + 31_000);
    const { db } = makeDb({
      auctions: [{ ...LIVE_LOT, timerFromFirstBid: false, endsAt }],
    });
    const result = await service(db).place('a-1', { amount: 100 }, ACTOR);
    expect(result.endsAt).toBe(endsAt.toISOString());
  });

  it('«чужой» класс: полная стоимость с наценкой округляется вверх и проверяется по балансу', async () => {
    const { db, bids, audit } = makeDb({
      dkp: { 'm-2': 151 },
    });
    // Хиллер ставит на предмет «ДД» с наценкой 50%: 101 × 1,5 = 151,5 → 152 > 151.
    await expect(
      service(db).place('a-1', { amount: 101 }, { memberId: 'm-2', isAdmin: false }),
    ).rejects.toThrow(BadRequestException);
    expect(bids).toHaveLength(0);
    expect(audit).toHaveLength(0);

    const ok = await service(db).place('a-1', { amount: 100 }, { memberId: 'm-2', isAdmin: false });
    expect(ok.bid).toMatchObject({ amount: 100, fullCost: 150, markupPct: 50 });
    expect(String(audit[0]!.comment)).toContain('полная стоимость 150, с наценкой 50%');
  });

  it('скидка за предпочитаемый предмет: сначала наценка, затем от неё скидка (решение 18)', async () => {
    // «Чужой» класс с предпочитаемым предметом: наценка 50%, скидка 10%
    // → 100 × 1,5 = 150 → 150 × 0,9 = 135.
    const { db, bids } = makeDb({
      dkp: { 'm-2': 1000 },
      members: [
        { id: 'm-2', nickname: 'Целитель', combatRole: 'HEALER', preferredItemId: 'item-1' },
      ],
    });
    const ok = await service(db).place('a-1', { amount: 100 }, { memberId: 'm-2', isAdmin: false });
    expect(ok.bid).toMatchObject({
      amount: 100,
      fullCost: 135,
      markupPct: 50,
      discountPct: 10,
    });
    expect(bids[0]).toMatchObject({ fullCost: 135, discountPct: 10 });
  });

  it('скидка «родному» классу с предпочитаемым предметом: 105 → 94,5 → 95', async () => {
    const { db } = makeDb({
      members: [{ id: 'm-1', nickname: 'Воин', combatRole: 'DPS', preferredItemId: 'item-1' }],
    });
    const ok = await service(db).place('a-1', { amount: 105 }, ACTOR);
    expect(ok.bid).toMatchObject({ fullCost: 95, markupPct: 0, discountPct: 10 });
  });

  it('скидка по желаемому архибосс-оружию — как по обычному пожеланию (#208)', async () => {
    const { db } = makeDb({
      members: [
        {
          id: 'm-1',
          nickname: 'Воин',
          combatRole: 'DPS',
          preferredArchbossItemId: 'item-1',
        },
      ],
    });
    const ok = await service(db).place('a-1', { amount: 105 }, ACTOR);
    expect(ok.bid).toMatchObject({ fullCost: 95, markupPct: 0, discountPct: 10 });
  });

  it('чужой предпочитаемый предмет скидки не даёт', async () => {
    const { db } = makeDb({
      members: [{ id: 'm-1', nickname: 'Воин', combatRole: 'DPS', preferredItemId: 'item-other' }],
    });
    const ok = await service(db).place('a-1', { amount: 100 }, ACTOR);
    expect(ok.bid).toMatchObject({ fullCost: 100, discountPct: 0 });
  });

  it('смена предпочтения после создания лота цену не меняет — снимок (решение 18)', async () => {
    const changedAfter = new Date('2026-11-09T10:00:00Z'); // лот создан 08-го
    const { db } = makeDb({
      members: [
        {
          id: 'm-1',
          nickname: 'Воин',
          combatRole: 'DPS',
          preferredItemId: 'item-other',
          prevPreferredItemId: 'item-1',
          preferredItemChangedAt: changedAfter,
        },
      ],
    });
    const ok = await service(db).place('a-1', { amount: 100 }, ACTOR);
    expect(ok.bid).toMatchObject({ fullCost: 90, discountPct: 10 }); // 100 × 0,9
  });

  it('снятие предпочтения после создания лота скидку сохраняет, смена роли — наценку', async () => {
    const changedAfter = new Date('2026-11-09T10:00:00Z');
    const { db } = makeDb({
      dkp: { 'm-2': 1000 },
      members: [
        {
          id: 'm-2',
          nickname: 'Целитель',
          combatRole: 'HEALER', // сейчас хил, при создании лота был ДД — «родной»
          prevCombatRole: 'DPS',
          combatRoleChangedAt: changedAfter,
          preferredItemId: null, // выбор снят после создания лота — скидка остаётся
          prevPreferredItemId: 'item-1',
          preferredItemChangedAt: changedAfter,
        },
      ],
    });
    const ok = await service(db).place('a-1', { amount: 100 }, { memberId: 'm-2', isAdmin: false });
    expect(ok.bid).toMatchObject({ fullCost: 90, markupPct: 0, discountPct: 10 });
  });

  it('замороженные лидирующие ставки по другим лотам уменьшают доступный баланс', async () => {
    const other: AuctionSeed = { ...LIVE_LOT, id: 'a-2', itemName: 'Щит' };
    const { db } = makeDb({
      auctions: [{ ...LIVE_LOT }, other],
      bids: [{ auctionId: 'a-2', memberId: 'm-1', amount: 950, fullCost: 950 }],
      dkp: { 'm-1': 1050 },
    });
    // Доступно 1050 − 950 = 100.
    await expect(service(db).place('a-1', { amount: 101 }, ACTOR)).rejects.toThrow(
      /Недостаточно доступного баланса: нужно 101, доступно 100/,
    );
    await expect(service(db).place('a-1', { amount: 100 }, ACTOR)).resolves.toMatchObject({
      bid: { amount: 100 },
    });
  });

  it('перебитая ставка не замораживает средства', async () => {
    const other: AuctionSeed = { ...LIVE_LOT, id: 'a-2', itemName: 'Щит' };
    const { db } = makeDb({
      auctions: [{ ...LIVE_LOT }, other],
      bids: [
        { auctionId: 'a-2', memberId: 'm-1', amount: 950, fullCost: 950 },
        { auctionId: 'a-2', memberId: 'm-2', amount: 960, fullCost: 960 },
      ],
      dkp: { 'm-1': 1000 },
    });
    await expect(service(db).place('a-1', { amount: 100 }, ACTOR)).resolves.toBeDefined();
  });

  it('резервный админ без члена гильдии ставить не может — 403', async () => {
    const { db, bids, audit } = makeDb({});
    await expect(
      service(db).place('a-1', { amount: 100 }, { memberId: null, isAdmin: true }),
    ).rejects.toThrow(ForbiddenException);
    expect(bids).toHaveLength(0);
    expect(audit).toHaveLength(0);
  });

  it('некорректная сумма — 400 до обращения к БД', async () => {
    const { db, audit } = makeDb({});
    await expect(service(db).place('a-1', { amount: -1 }, ACTOR)).rejects.toThrow(
      BadRequestException,
    );
    expect(audit).toHaveLength(0);
  });

  it('несуществующий лот — 404', async () => {
    const { db } = makeDb({});
    await expect(service(db).place('nope', { amount: 100 }, ACTOR)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('игрок без боевой роли платит наценку', async () => {
    const { db } = makeDb({
      members: [{ id: 'm-1', nickname: 'Безролевой', combatRole: null }],
      dkp: { 'm-1': 1000 },
    });
    const result = await service(db).place('a-1', { amount: 100 }, ACTOR);
    expect(result.bid).toMatchObject({ fullCost: 150, markupPct: 50 });
  });

  it('история ставок открыта и упорядочена по времени', async () => {
    const { db } = makeDb({
      bids: [
        { auctionId: 'a-1', memberId: 'm-1', amount: 100, fullCost: 100 },
        { auctionId: 'a-1', memberId: 'm-2', amount: 105, fullCost: 158, markupPct: 50 },
      ],
    });
    const list = await service(db).list('a-1');
    expect(list.map((row) => row.amount)).toEqual([100, 105]);
    expect(list[1]).toMatchObject({ memberName: 'Целитель', fullCost: 158, markupPct: 50 });
  });
});

describe('BidsService: события realtime (issue #97)', () => {
  const events = (): AuctionEventsPort => ({
    lotCreated: jest.fn(),
    bidPlaced: jest.fn(),
    bidsRemoved: jest.fn(),
    lotUpdated: jest.fn(),
    lotRestarted: jest.fn(),
    lotClosed: jest.fn(),
    userAccessRevoked: jest.fn(),
  });

  it('принятая ставка отправляет событие после фиксации — с новой ставкой и окончанием', async () => {
    const emitted = events();
    const { db } = makeDb({});
    const result = await new BidsService(db, () => NOW, emitted).place(
      'a-1',
      { amount: 100 },
      ACTOR,
    );
    expect(emitted.bidPlaced).toHaveBeenCalledTimes(1);
    expect(emitted.bidPlaced).toHaveBeenCalledWith('a-1', result.bid, result.endsAt);
  });

  it('отклонённая ставка события не отправляет — «не выглядит принятой»', async () => {
    const emitted = events();
    const { db } = makeDb({
      bids: [{ auctionId: 'a-1', memberId: 'm-2', amount: 100, fullCost: 100 }],
    });
    await expect(
      new BidsService(db, () => NOW, emitted).place('a-1', { amount: 104 }, ACTOR),
    ).rejects.toThrow(BadRequestException);
    expect(emitted.bidPlaced).not.toHaveBeenCalled();
  });
});
