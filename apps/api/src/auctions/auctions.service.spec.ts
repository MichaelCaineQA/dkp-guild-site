import { NotFoundException } from '@nestjs/common';
import type { AuditWriter } from '../members/members.service';
import type { AuctionListRow, ItemTargetRole } from '@dkp/shared';
import { AuctionsService, type AuctionsDb } from './auctions.service';

/** Настройки аукциона как Map Setting-строк (как в loot.service.spec). */
const SETTINGS = new Map<string, number>([
  ['auction.step', 5],
  ['auction.liveDurationSec', 90],
  ['auction.longDurationDays', 2],
  ['auction.antiSnipeLiveSec', 30],
  ['auction.antiSnipeExtendLiveSec', 30],
  ['auction.antiSnipeLongSec', 600],
  ['auction.antiSnipeExtendLongSec', 600],
  ['auction.noBidTimeoutSec', 120],
  ['auction.foreignClassMarkupPct', 50],
  ['auction.preferredItemDiscountPct', 10],
]);

const settingsDb = () => ({
  setting: {
    findMany: async () => [...SETTINGS.entries()].map(([key, value]) => ({ key, value })),
  },
});

const auditDb = () => {
  const audit: Array<Record<string, unknown>> = [];
  return {
    audit,
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        audit.push(data);
      },
    } as AuditWriter,
  };
};

const noopAudit: AuditWriter = { create: async () => undefined };

interface LotSeed {
  id: string;
  status?: string;
  endsAt?: Date | null;
  createdAt?: Date;
  itemName?: string;
  itemId?: string;
  rarity?: string | null;
  targetRoles?: ItemTargetRole[];
  bids?: Array<{ memberId: string; nickname: string; amount: number; fullCost?: number }>;
  award?: {
    winnerId: string;
    nickname: string;
    finalPrice: number;
    /** Подтверждённая передача предмета (#388); отсутствует — предмет не выдан. */
    handedOffAt?: Date | null;
    handedOffBy?: string | null;
  } | null;
}

type Order = Array<Record<string, 'asc' | 'desc'>>;

/** Сортировка как в базе: ключи по порядку, NULL — в конце по возрастанию. */
function sortLikeDb<T extends Record<string, unknown>>(rows: T[], orderBy: Order): T[] {
  const compare = (a: unknown, b: unknown) => {
    if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
    const left = String(a);
    const right = String(b);
    return left < right ? -1 : left > right ? 1 : 0;
  };
  return [...rows].sort((a, b) => {
    for (const [key, dir] of orderBy.flatMap((order) => Object.entries(order))) {
      const av = a[key];
      const bv = b[key];
      if (av == null || bv == null) {
        if (av === bv) continue;
        return av == null ? 1 : -1;
      }
      const result = compare(av, bv);
      if (result !== 0) return dir === 'desc' ? -result : result;
    }
    return 0;
  });
}

/** Просматривающий со снимком предпочтения (решение 18). */
function makeDb(
  lots: LotSeed[],
  viewer?: {
    id: string;
    preferredItemId: string | null;
    prevPreferredItemId?: string | null;
    preferredItemChangedAt?: Date | null;
    preferredArchbossItemId?: string | null;
    prevPreferredArchbossItemId?: string | null;
    preferredArchbossItemChangedAt?: Date | null;
  },
): AuctionsDb & { queries: string[]; counts: string[] } {
  const queries: string[] = [];
  const counts: string[] = [];
  const stored = (lot: LotSeed) => ({
    id: lot.id,
    status: lot.status ?? 'OPEN',
    createdAt: lot.createdAt ?? new Date('2026-11-10T17:00:00Z'),
    endsAt: lot.endsAt ?? null,
  });
  const countOf = (where: { status: string }) =>
    lots.filter((lot) => (lot.status ?? 'OPEN') === where.status).length;
  return {
    queries,
    counts,
    async $transaction(work) {
      return work(this);
    },
    ...settingsDb(),
    auditLog: noopAudit,
    item: { findUnique: async () => null },
    lootDrop: {
      create: async () => {
        throw new Error('не должен вызываться');
      },
    },
    auction: {
      findUnique: async () => null,
      create: async () => {
        throw new Error('не должен вызываться');
      },
      findMany: async ({ where, orderBy, skip = 0, take }) => {
        queries.push(JSON.stringify({ where, orderBy, skip, take }));
        // как настоящая база: фильтр статуса, порядок и срез страницы
        const matched = sortLikeDb(
          lots.map(stored).filter((lot) => lot.status === where.status),
          orderBy,
        ).slice(skip, take === undefined ? undefined : skip + take);
        return matched.map(({ id }) => {
          const lot = lots.find((seed) => seed.id === id)!;
          return {
            id: lot.id,
            status: lot.status ?? 'OPEN',
            property: null,
            startPrice: 100,
            step: 5,
            timerFromFirstBid: true,
            durationSec: 90,
            antiSnipeSec: 30,
            antiSnipeExtendSec: 30,
            noBidTimeoutSec: 120,
            markupPct: 50,
            discountPct: 10,
            firstBidAt: lot.bids?.length ? new Date('2026-11-10T18:00:00Z') : null,
            endsAt: lot.endsAt ?? null,
            createdAt: lot.createdAt ?? new Date('2026-11-10T17:00:00Z'),
            lootDrop: {
              itemId: lot.itemId ?? 'item-1',
              item: {
                name: lot.itemName ?? 'Предмет',
                rarity: lot.rarity ?? null,
                targetRoles: lot.targetRoles ?? (['ALL'] as ItemTargetRole[]),
              },
            },
            bids: (lot.bids ?? []).map((bid, index) => ({
              id: `${lot.id}-b${index + 1}`,
              memberId: bid.memberId,
              amount: bid.amount,
              fullCost: bid.fullCost ?? bid.amount,
              member: { nickname: bid.nickname },
            })),
            award: lot.award
              ? {
                  winnerId: lot.award.winnerId,
                  finalPrice: lot.award.finalPrice,
                  markupPct: 0,
                  discountPct: 0,
                  handedOffAt: lot.award.handedOffAt ?? null,
                  handedOffBy:
                    lot.award.handedOffAt && lot.award.handedOffBy
                      ? { nickname: lot.award.handedOffBy }
                      : null,
                  handedOffByAdmin: false,
                  winner: { nickname: lot.award.nickname },
                }
              : null,
          };
        });
      },
      count: async ({ where }) => {
        counts.push(where.status);
        return countOf(where);
      },
    },
    member: {
      findMany: async () => [],
      findUnique: async ({ where }) =>
        viewer && viewer.id === where.id
          ? {
              id: viewer.id,
              preferredItemId: viewer.preferredItemId,
              prevPreferredItemId: viewer.prevPreferredItemId ?? null,
              preferredItemChangedAt: viewer.preferredItemChangedAt ?? null,
              preferredArchbossItemId: viewer.preferredArchbossItemId ?? null,
              prevPreferredArchbossItemId: viewer.prevPreferredArchbossItemId ?? null,
              preferredArchbossItemChangedAt: viewer.preferredArchbossItemChangedAt ?? null,
            }
          : null,
    },
    lootAward: { findMany: async () => [], count: async () => 0 },
  } as AuctionsDb & { queries: string[]; counts: string[] };
}

/** Страница вкладки целиком, как её читает экран аукциона. */
async function listAll(
  db: AuctionsDb,
  status: 'OPEN' | 'CLOSED' | 'CANCELLED',
  viewerMemberId: string | null = null,
) {
  const first = await new AuctionsService(db).list({ status }, viewerMemberId);
  const rest: AuctionListRow[] = [];
  for (let offset = first.total === 0 ? 0 : 20; offset < first.total; offset += 20) {
    rest.push(...(await new AuctionsService(db).list({ status, offset }, viewerMemberId)).entries);
  }
  return { ...first, entries: [...first.entries, ...rest] };
}

describe('AuctionsService (issue #98)', () => {
  it('открытые лоты: ведущая ставка, моя ставка и лидирую ли я', async () => {
    const db0 = makeDb([
      {
        id: 'a-1',
        endsAt: new Date('2026-11-10T18:01:30Z'),
        bids: [
          { memberId: 'm-1', nickname: 'Воин', amount: 100 },
          { memberId: 'm-2', nickname: 'Целитель', amount: 150, fullCost: 225 },
        ],
      },
    ]);
    const { entries: rows } = await listAll(db0, 'OPEN', 'm-1');

    expect(rows).toHaveLength(1);
    expect(rows[0]!.topBid).toMatchObject({ memberName: 'Целитель', amount: 150, fullCost: 225 });
    expect(rows[0]!.myBid).toEqual({ amount: 100, leading: false });
    // та же ставка максимальная у автора — leading: true
    const mineLead = (
      await listAll(
        makeDb([{ id: 'a-1', bids: [{ memberId: 'm-1', nickname: 'Воин', amount: 100 }] }]),
        'OPEN',
        'm-1',
      )
    ).entries;
    expect(mineLead[0]!.myBid).toEqual({ amount: 100, leading: true });
  });

  it('без ставок просматривающего myBid=null; без входа — тоже', async () => {
    const rows = (
      await listAll(
        makeDb([{ id: 'a-1', bids: [{ memberId: 'm-2', nickname: 'Хил', amount: 10 }] }]),
        'OPEN',
        null,
      )
    ).entries;
    expect(rows[0]!.myBid).toBeNull();
  });

  it('myPreferred — снимок предпочтения на момент создания лота (#101)', async () => {
    const lots = [
      { id: 'old', createdAt: new Date('2026-11-01T10:00:00Z') },
      { id: 'new', createdAt: new Date('2026-11-09T10:00:00Z') },
    ];
    // Предмет выбирали до обоих лотов, сменили 10-го — после создания обоих.
    const viewer = {
      id: 'm-1',
      preferredItemId: 'item-2',
      prevPreferredItemId: 'item-1',
      preferredItemChangedAt: new Date('2026-11-10T10:00:00Z'),
    };
    const rows = (await listAll(makeDb(lots, viewer), 'OPEN', 'm-1')).entries;
    expect(rows.map((row) => row.myPreferred)).toEqual([true, true]);
    expect(rows.map((row) => row.discountPct)).toEqual([10, 10]);

    // Смена до создания нового лота: старый лот — со скидкой, новый — без.
    const viewer2 = {
      id: 'm-1',
      preferredItemId: 'item-2',
      prevPreferredItemId: 'item-1',
      preferredItemChangedAt: new Date('2026-11-05T10:00:00Z'),
    };
    const rows2 = (await listAll(makeDb(lots, viewer2), 'OPEN', 'm-1')).entries;
    expect(rows2.map((row) => row.myPreferred)).toEqual([true, false]);

    // Другой предмет в предпочтениях — скидки нет на любом лоте.
    const viewer3 = { id: 'm-1', preferredItemId: 'item-other' };
    const rows3 = (await listAll(makeDb(lots, viewer3), 'OPEN', 'm-1')).entries;
    expect(rows3.map((row) => row.myPreferred)).toEqual([false, false]);
  });

  it('myPreferred — и по желаемому архибосс-оружию, без обычного желания (#208)', async () => {
    const lots = [
      { id: 'old', createdAt: new Date('2026-11-01T10:00:00Z') },
      { id: 'new', createdAt: new Date('2026-11-09T10:00:00Z') },
    ];
    const viewer = {
      id: 'm-1',
      preferredItemId: null,
      preferredArchbossItemId: 'item-1',
      prevPreferredArchbossItemId: null,
      preferredArchbossItemChangedAt: null,
    };
    const rows = (await listAll(makeDb(lots, viewer), 'OPEN', 'm-1')).entries;
    expect(rows.map((row) => row.myPreferred)).toEqual([true, true]);
  });

  it('завершённый лот несёт победителя, архив сортируется свежими сверху', async () => {
    const db = makeDb([
      {
        id: 'old',
        status: 'CLOSED',
        createdAt: new Date('2026-11-09T10:00:00Z'),
        award: { winnerId: 'm-2', nickname: 'Хил', finalPrice: 300 },
      },
      { id: 'new', status: 'CLOSED', createdAt: new Date('2026-11-10T10:00:00Z') },
    ]);
    const rows = (await listAll(db, 'CLOSED', 'm-2')).entries;
    expect(rows.map((row) => row.id)).toEqual(['new', 'old']);
    expect(rows[1]!.winner).toMatchObject({ memberName: 'Хил', finalPrice: 300 });
    // архив читается страницей: срез в базе, порядок — новые сверху с id в конце
    expect(JSON.parse(db.queries[0]!)).toMatchObject({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 0,
      take: 20,
    });
  });

  it('«Завершённые» — общая вкладка ожидающих выдачи и завершённых: ожидающие впереди (#388)', async () => {
    const handedOffAt = new Date('2026-11-10T12:00:00Z');
    const db = makeDb([
      // база отдаёт архив вперемешку, новые сверху
      { id: 'done-new', status: 'CLOSED', createdAt: new Date('2026-11-10T10:00:00Z') },
      {
        id: 'wait-new',
        status: 'PENDING_HANDOFF',
        createdAt: new Date('2026-11-10T09:00:00Z'),
        award: { winnerId: 'm-1', nickname: 'Воин', finalPrice: 150 },
      },
      {
        id: 'done-old',
        status: 'CLOSED',
        createdAt: new Date('2026-11-08T10:00:00Z'),
        award: {
          winnerId: 'm-2',
          nickname: 'Хил',
          finalPrice: 300,
          handedOffAt,
          handedOffBy: 'Офицер',
        },
      },
      {
        id: 'wait-old',
        status: 'PENDING_HANDOFF',
        createdAt: new Date('2026-11-07T10:00:00Z'),
        award: { winnerId: 'm-3', nickname: 'Маг', finalPrice: 20 },
      },
      { id: 'live', status: 'OPEN', createdAt: new Date('2026-11-11T10:00:00Z') },
      { id: 'gone', status: 'CANCELLED', createdAt: new Date('2026-11-11T10:00:00Z') },
    ]);
    const { entries: rows, total } = await listAll(db, 'CLOSED', null);
    // обе группы вкладки посчитаны и прочитаны каждая своим запросом
    expect(db.counts.slice(0, 2)).toEqual(['PENDING_HANDOFF', 'CLOSED']);
    expect(db.queries[0]).toContain('"status":"PENDING_HANDOFF"');
    expect(db.queries[1]).toContain('"status":"CLOSED"');
    expect(total).toBe(4);
    expect(rows.map((row) => [row.id, row.status])).toEqual([
      ['wait-new', 'PENDING_HANDOFF'],
      ['wait-old', 'PENDING_HANDOFF'],
      ['done-new', 'CLOSED'],
      ['done-old', 'CLOSED'],
    ]);
    // ожидающий: получатель и цена зафиксированы, отметки о передаче нет
    expect(rows[0]!.winner).toMatchObject({
      memberName: 'Воин',
      finalPrice: 150,
      handedOffAt: null,
      handedOffBy: null,
    });
    // завершённый до появления отметки — без выдуманных автора и времени
    expect(rows[2]!.winner).toBeNull();
    expect(rows[3]!.winner).toMatchObject({
      handedOffAt: handedOffAt.toISOString(),
      handedOffBy: 'Офицер',
    });

    // отменённые остаются в своём разделе
    const cancelled = await listAll(db, 'CANCELLED', null);
    expect(cancelled.entries.map((row) => row.id)).toEqual(['gone']);
  });

  it('страницы лотов: срез в базе, общее число вкладки, без пропусков и дублей (#389)', async () => {
    const db = makeDb(
      Array.from({ length: 25 }, (_, index) => ({
        id: `open-${index}`,
        createdAt: new Date(Date.UTC(2026, 10, 1 + index)),
        endsAt: new Date(Date.UTC(2026, 10, 1 + index, 12)),
      })),
    );
    const service = new AuctionsService(db);
    const first = await service.list({ status: 'OPEN' });
    expect(first.total).toBe(25);
    expect(first.entries).toHaveLength(20);
    // id — последний ключ сортировки: строки не прыгают между страницами
    expect(JSON.parse(db.queries[0]!).orderBy).toEqual([
      { endsAt: 'asc' },
      { createdAt: 'asc' },
      { id: 'asc' },
    ]);
    expect(db.counts).toEqual(['OPEN']);

    const second = await service.list({ status: 'OPEN', offset: '20', limit: '20' });
    expect(second.entries).toHaveLength(5);
    expect(second.total).toBe(25);
    const ids = [...first.entries, ...second.entries].map((row) => row.id);
    expect(new Set(ids).size).toBe(25);
    // открытые — по ближайшему окончанию
    expect(first.entries[0]!.id).toBe('open-0');
    expect(second.entries.at(-1)!.id).toBe('open-24');
  });

  it('«Завершённые» листаются через стык групп: ожидающие, затем завершённые, без пропусков (#389)', async () => {
    const day = (index: number) => new Date(Date.UTC(2026, 10, 1 + index));
    const db = makeDb([
      ...Array.from({ length: 3 }, (_, index) => ({
        id: `wait-${index}`,
        status: 'PENDING_HANDOFF',
        createdAt: day(index),
        award: { winnerId: 'm-1', nickname: 'Воин', finalPrice: 150 },
      })),
      ...Array.from({ length: 30 }, (_, index) => ({
        id: `done-${index}`,
        status: 'CLOSED',
        createdAt: day(10 + index),
      })),
    ]);
    const service = new AuctionsService(db);
    const first = await service.list({ status: 'CLOSED' });
    expect(first.total).toBe(33);
    expect(first.entries).toHaveLength(20);
    expect(first.entries.map((row) => row.id)).toEqual([
      'wait-2',
      'wait-1',
      'wait-0',
      ...Array.from({ length: 17 }, (_, index) => `done-${29 - index}`),
    ]);
    // окно на стыке делится между группами
    expect(JSON.parse(db.queries[0])).toMatchObject({ skip: 0, take: 3 });
    expect(JSON.parse(db.queries[1])).toMatchObject({ skip: 0, take: 17 });

    const second = await service.list({ status: 'CLOSED', offset: 20 });
    expect(second.entries.map((row) => row.id)).toEqual(
      Array.from({ length: 13 }, (_, index) => `done-${12 - index}`),
    );
    // окно целиком во второй группе — первую базу не читаем
    expect(db.queries.slice(2)).toHaveLength(1);
    expect(JSON.parse(db.queries[2]!)).toMatchObject({ skip: 17, take: 20 });

    const ids = [...first.entries, ...second.entries].map((row) => row.id);
    expect(new Set(ids).size).toBe(33);
  });

  it('некорректные параметры страницы отклоняются до базы', async () => {
    const db = makeDb([]);
    await expect(new AuctionsService(db).list({ limit: 999 })).rejects.toThrow();
    await expect(new AuctionsService(db).list({ status: 'GONE' })).rejects.toThrow();
    await expect(new AuctionsService(db).list({ offset: -1 })).rejects.toThrow();
    expect(db.queries).toHaveLength(0);
    expect(db.counts).toHaveLength(0);
  });

  it('виджет «Мой аукцион»: открытый лот с ближайшим окончанием среди моих ставок', async () => {
    const db = makeDb([
      {
        id: 'a-first',
        endsAt: new Date('2026-11-10T18:05:00Z'),
        itemName: 'Клинок',
        bids: [{ memberId: 'm-1', nickname: 'Воин', amount: 100 }],
      },
      {
        id: 'a-mine-later',
        endsAt: new Date('2026-11-10T19:00:00Z'),
        bids: [{ memberId: 'm-1', nickname: 'Воин', amount: 50 }],
      },
      {
        id: 'a-not-mine',
        endsAt: new Date('2026-11-10T18:01:00Z'),
        bids: [{ memberId: 'm-9', nickname: 'Чужой', amount: 500 }],
      },
    ]);
    const widget = await new AuctionsService(db).myNearestBidLot('m-1');
    expect(widget).toMatchObject({
      lotId: 'a-first',
      itemName: 'Клинок',
      status: 'OPEN',
      endsAt: '2026-11-10T18:05:00.000Z',
      topBid: { amount: 100, memberName: 'Воин' },
    });
  });

  it('виджет без ставок или без Member — null', async () => {
    const db = makeDb([{ id: 'a-1', bids: [{ memberId: 'm-9', nickname: 'Чужой', amount: 5 }] }]);
    expect(await new AuctionsService(db).myNearestBidLot('m-1')).toBeNull();
    expect(await new AuctionsService(db).myNearestBidLot(null)).toBeNull();
  });
});

/** Лут-лог (issue #99): строка — только фактическая выдача (LootAward). */
interface AwardSeed {
  id: string;
  winnerId?: string;
  winnerName?: string;
  finalPrice?: number;
  markupPct?: number;
  createdAt?: Date;
  lotId?: string;
  itemId?: string;
  eventId?: string | null;
  eventName?: string;
  /** Статус лота и подтверждённая передача предмета (#388). */
  lotStatus?: string;
  handedOffAt?: Date | null;
}

function makeLootDb(awards: AwardSeed[]): AuctionsDb & {
  findWhere: Array<Record<string, unknown>>;
  page: Array<Record<string, unknown>>;
} {
  const findWhere: Array<Record<string, unknown>> = [];
  const page: Array<Record<string, unknown>> = [];
  const db: AuctionsDb & {
    findWhere: Array<Record<string, unknown>>;
    page: Array<Record<string, unknown>>;
  } = {
    $transaction: async (work) => work(db),
    findWhere,
    page,
    ...settingsDb(),
    auditLog: noopAudit,
    item: { findUnique: async () => null },
    lootDrop: {
      create: async () => {
        throw new Error('не должен вызываться');
      },
    },
    auction: {
      findUnique: async () => null,
      create: async () => {
        throw new Error('не должен вызываться');
      },
      findMany: async () => [],
      count: async () => 0,
    },
    member: {
      findMany: async () => [],
      findUnique: async () => null,
    },
    lootAward: {
      findMany: async ({ where, take, skip }) => {
        findWhere.push(where);
        page.push({ take, skip });
        return awards
          .filter((award) => !where.winnerId || award.winnerId === where.winnerId)
          .slice(skip, take === undefined ? undefined : skip + take)
          .map((award) => ({
            id: award.id,
            finalPrice: award.finalPrice ?? 100,
            markupPct: award.markupPct ?? 0,
            discountPct: 0,
            createdAt: award.createdAt ?? new Date('2026-11-10T19:00:00Z'),
            handedOffAt: award.handedOffAt ?? null,
            winner: { id: award.winnerId ?? 'm-1', nickname: award.winnerName ?? 'Воин' },
            auction: {
              id: award.lotId ?? 'a-1',
              status: award.lotStatus ?? 'CLOSED',
              lootDrop: {
                itemId: award.itemId ?? 'i-1',
                event:
                  award.eventId === null
                    ? null
                    : {
                        id: award.eventId ?? 'e-1',
                        name: award.eventName ?? 'Поход',
                        startsAt: new Date('2026-11-10T18:00:00Z'),
                      },
                item: { name: 'Клинок', rarity: 'эпический' },
              },
            },
          }));
      },
      count: async ({ where }) =>
        awards.filter((award) => !where.winnerId || award.winnerId === where.winnerId).length,
    },
  };
  return db as never;
}

describe('AuctionsService.lootLog (issue #99)', () => {
  it('строка лут-лога: предмет, получатель, событие, фактическая стоимость с наценкой', async () => {
    const service = new AuctionsService(
      makeLootDb([{ id: 'w-1', finalPrice: 225, markupPct: 50 }]),
    );
    const result = await service.lootLog({});
    expect(result.total).toBe(1);
    expect(result.entries[0]).toMatchObject({
      awardId: 'w-1',
      lotId: 'a-1',
      itemName: 'Клинок',
      rarity: 'эпический',
      winnerId: 'm-1',
      winnerName: 'Воин',
      finalPrice: 225,
      markupPct: 50,
      eventId: 'e-1',
      eventName: 'Поход',
      eventStartsAt: '2026-11-10T18:00:00.000Z',
      createdAt: '2026-11-10T19:00:00.000Z',
    });
  });

  it('фильтр по игроку уходит в запрос как winnerId', async () => {
    const db = makeLootDb([]);
    await new AuctionsService(db).lootLog({ memberId: 'm-2' });
    expect(db.findWhere[0]).toEqual({ winnerId: 'm-2' });
  });

  it('фильтры по событию и предмету идут через лот и дроп, вместе с игроком', async () => {
    const db = makeLootDb([]);
    await new AuctionsService(db).lootLog({ eventId: 'e-9' });
    expect(db.findWhere[0]).toEqual({ auction: { lootDrop: { eventId: 'e-9' } } });

    await new AuctionsService(db).lootLog({ itemId: 'i-7' });
    expect(db.findWhere[1]).toEqual({ auction: { lootDrop: { itemId: 'i-7' } } });

    await new AuctionsService(db).lootLog({ memberId: 'm-2', eventId: 'e-9', itemId: 'i-7' });
    expect(db.findWhere[2]).toEqual({
      winnerId: 'm-2',
      auction: { lootDrop: { eventId: 'e-9', itemId: 'i-7' } },
    });
  });

  it('без фильтров where пуст — все выдачи; пагинация применяется', async () => {
    const db = makeLootDb([
      { id: 'w-1', createdAt: new Date('2026-11-10T19:00:00Z') },
      { id: 'w-2', createdAt: new Date('2026-11-09T19:00:00Z') },
    ]);
    const service = new AuctionsService(db);
    const first = await service.lootLog({});
    expect(first.total).toBe(2);
    expect(db.findWhere[0]).toEqual({});
    expect(db.page[0]).toEqual({ take: 50, skip: 0 });

    const second = await service.lootLog({ limit: 1, offset: 1 });
    expect(second.entries.map((row) => row.awardId)).toEqual(['w-2']);
    expect(second.total).toBe(2);
  });

  it('некорректный запрос отклоняется до БД', async () => {
    const db = makeLootDb([]);
    await expect(new AuctionsService(db).lootLog({ limit: 999 })).rejects.toThrow();
    expect(db.findWhere).toHaveLength(0);
  });

  it('выдача лота вне ивента: event-поля null (#137)', async () => {
    const result = await new AuctionsService(makeLootDb([{ id: 'w-1', eventId: null }])).lootLog(
      {},
    );
    expect(result.entries[0]).toMatchObject({
      awardId: 'w-1',
      eventId: null,
      eventName: null,
      eventStartsAt: null,
    });
  });

  it('строка различает ожидающий выдачу, выданный и исторический лоты (#388)', async () => {
    const handedOffAt = new Date('2026-11-11T12:00:00Z');
    const result = await new AuctionsService(
      makeLootDb([
        { id: 'w-wait', lotStatus: 'PENDING_HANDOFF' },
        { id: 'w-done', lotStatus: 'CLOSED', handedOffAt },
        { id: 'w-legacy', lotStatus: 'CLOSED' },
      ]),
    ).lootLog({});
    expect(result.entries.map((row) => [row.awardId, row.lotStatus, row.handedOffAt])).toEqual([
      ['w-wait', 'PENDING_HANDOFF', null],
      ['w-done', 'CLOSED', handedOffAt.toISOString()],
      // завершён до появления отметки: время передачи неизвестно
      ['w-legacy', 'CLOSED', null],
    ]);
  });
});

/** Фейк БД для создания лота вне ивента (#137). */
function makeCreateDb(
  item: {
    id: string;
    name: string;
    targetRoles?: ItemTargetRole[];
    defaultStartPrice?: number | null;
  } | null,
) {
  const { audit, auditLog } = auditDb();
  const created = {
    drop: null as { data: { eventId: null; itemId: string } } | null,
    auction: null as Record<string, unknown> | null,
  };
  const emitted: unknown[] = [];
  const events = {
    lotCreated: (lot: unknown) => {
      emitted.push(lot);
    },
    bidPlaced: () => undefined,
    lotUpdated: () => undefined,
    lotClosed: () => undefined,
  };
  const db = {
    $transaction: async (work: (tx: AuctionsDb) => Promise<unknown>) =>
      work(db as unknown as AuctionsDb),
    ...settingsDb(),
    auditLog,
    item: {
      findUnique: async () =>
        item
          ? {
              id: item.id,
              name: item.name,
              rarity: null,
              slot: null,
              targetRoles: item.targetRoles ?? (['DPS'] as ItemTargetRole[]),
              defaultStartPrice: item.defaultStartPrice ?? null,
            }
          : null,
    },
    lootDrop: {
      create: async ({ data }: { data: { eventId: null; itemId: string } }) => {
        created.drop = { data: { ...data } };
        return { id: 'drop-1', createdAt: new Date('2026-11-12T10:00:00Z') };
      },
    },
    auction: {
      findMany: async () => [],
      create: async ({ data }: { data: Record<string, unknown> }) => {
        created.auction = { ...data };
        return {
          id: 'auc-1',
          status: 'OPEN',
          ...data,
          firstBidAt: null,
          createdAt: new Date('2026-11-12T10:00:00Z'),
        } as never;
      },
    },
    member: { findMany: async () => [], findUnique: async () => null },
    lootAward: { findMany: async () => [], count: async () => 0 },
  };
  return { db: db as unknown as AuctionsDb, created, audit, emitted, events };
}

const LONG_LOT_BODY = {
  itemId: 'item-1',
  startPrice: 120,
  step: 5,
  timerKind: 'OPENING',
  durationValue: 2,
  durationUnit: 'DAYS',
  antiSnipeSec: 600,
  noBidTimeoutSec: undefined,
};

describe('AuctionsService.createLot — лот вне ивента (#137)', () => {
  it('дефолты по предмету: рекомендованная цена и настройки', async () => {
    const { db } = makeCreateDb({ id: 'item-1', name: 'Клинок', defaultStartPrice: 120 });
    const defaults = await new AuctionsService(db).defaultsForItem('item-1');
    expect(defaults).toMatchObject({
      startPrice: 120,
      step: 5,
      markupPct: 50,
      discountPct: 10,
      long: { durationValue: 2, durationUnit: 'DAYS', antiSnipeSec: 600 },
    });
  });

  it('дефолты: предмет не найден — 404', async () => {
    const { db } = makeCreateDb(null);
    await expect(new AuctionsService(db).defaultsForItem('nope')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('длинный лот: дроп без ивента, снапшоты настроек, endsAt от открытия', async () => {
    const fake = makeCreateDb({ id: 'item-1', name: 'Клинок' });
    const before = Date.now();
    const lot = await new AuctionsService(fake.db as AuctionsDb, fake.events as never).createLot(
      LONG_LOT_BODY,
      { memberId: 'm-1', isAdmin: false },
    );
    expect(fake.created.drop).toEqual({ data: { eventId: null, itemId: 'item-1' } });
    expect(fake.created.auction).toMatchObject({
      lootDropId: 'drop-1',
      startPrice: 120,
      step: 5,
      durationSec: 2 * 86_400,
      timerFromFirstBid: false,
      antiSnipeSec: 600,
      antiSnipeExtendSec: 600, // из настроек для длинного лота
      noBidTimeoutSec: null,
      markupPct: 50,
      discountPct: 10,
      targetRoles: ['DPS'],
    });
    const endsAt = fake.created.auction!.endsAt as Date;
    expect(endsAt.getTime()).toBeGreaterThanOrEqual(before + 2 * 86_400 * 1000);
    expect(lot).toMatchObject({ id: 'auc-1', status: 'OPEN', timerKind: 'OPENING' });
    // аудит и рассылка нового лота в общий канал
    expect(fake.audit[0]).toMatchObject({
      action: 'AUCTION_CREATE',
      entityType: 'Auction',
      entityId: 'auc-1',
      actorMemberId: 'm-1',
    });
    expect(String(fake.audit[0]!.comment)).toContain('хранилище гильдии');
    expect(fake.emitted).toHaveLength(1);
  });

  it('живая раздача: endsAt=null до первой ставки, тайм-аут без ставок', async () => {
    const fake = makeCreateDb({ id: 'item-1', name: 'Клинок' });
    await new AuctionsService(fake.db as AuctionsDb, fake.events as never).createLot(
      {
        ...LONG_LOT_BODY,
        timerKind: 'FIRST_BID',
        durationValue: 1.5,
        durationUnit: 'MINUTES',
        antiSnipeSec: 30,
        noBidTimeoutSec: 120,
      },
      { memberId: null, isAdmin: true },
    );
    expect(fake.created.auction).toMatchObject({
      timerFromFirstBid: true,
      durationSec: 90,
      endsAt: null,
      noBidTimeoutSec: 120,
      antiSnipeExtendSec: 30, // из настроек для живой раздачи
    });
    expect(fake.audit[0]).toMatchObject({ actorMemberId: null, actorIsAdmin: true });
  });

  it('некорректные параметры и неизвестный предмет отклоняются', async () => {
    const fake = makeCreateDb({ id: 'item-1', name: 'Клинок' });
    const service = new AuctionsService(fake.db as AuctionsDb);
    await expect(
      service.createLot(
        { ...LONG_LOT_BODY, durationValue: 15 },
        { memberId: 'm-1', isAdmin: false },
      ),
    ).rejects.toThrow();
    await expect(
      service.createLot({ ...LONG_LOT_BODY, itemId: '' }, { memberId: 'm-1', isAdmin: false }),
    ).rejects.toThrow();
    await expect(
      new AuctionsService(makeCreateDb(null).db).createLot(LONG_LOT_BODY, {
        memberId: 'm-1',
        isAdmin: false,
      }),
    ).rejects.toThrow(NotFoundException);
  });
});
