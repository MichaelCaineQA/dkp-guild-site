import { describe, expect, it } from 'vitest';
import {
  assignWinnerSchema,
  bidFullCost,
  canChangeProfileField,
  cancelLotSchema,
  checkBidAllowed,
  checkLotExtendAllowed,
  checkLotHandoffAllowed,
  checkLotRestartAllowed,
  compareFinishedLots,
  confirmLotHandoffSchema,
  createDropSchema,
  createLotSchema,
  createStandaloneLotSchema,
  endsAtAfterBid,
  extendLotSchema,
  frozenAmount,
  extendedEndsAt,
  hasAvailableBalance,
  isForeignBidder,
  isLotHandoffConfirmed,
  lotAwardRow,
  lotDurationSec,
  lotExpired,
  minBidAmount,
  placeBidSchema,
  prefersArchbossItemAtLotCreation,
  prefersItemAtLotCreation,
  restartLotSchema,
  restartedLotTimers,
  roleAtLotCreation,
  statusAfterTradingEnded,
  suggestLotDefaults,
  winningBid,
  ADMIN_DISPLAY_NAME,
  LOT_STATUS_LABELS,
  type AuctionSettingValues,
  type BidLotParams,
} from './auction';

const SETTINGS: AuctionSettingValues = {
  step: 1,
  liveDurationSec: 60,
  longDurationDays: 2,
  antiSnipeLiveSec: 30,
  antiSnipeLongSec: 600,
  noBidTimeoutSec: 120,
  foreignClassMarkupPct: 50,
  preferredItemDiscountPct: 10,
};

const LIVE_LOT = {
  startPrice: 100,
  step: 5,
  timerKind: 'FIRST_BID',
  durationValue: 1.5,
  durationUnit: 'MINUTES',
  antiSnipeSec: 30,
  noBidTimeoutSec: 120,
} as const;

describe('createLotSchema (issue #93)', () => {
  it('принимает живую раздачу с дробными минутами (90 сек)', () => {
    const parsed = createLotSchema.parse(LIVE_LOT);
    expect(lotDurationSec(parsed.durationValue, parsed.durationUnit)).toBe(90);
  });

  it('принимает длинный лот в днях без тайм-аута без ставок', () => {
    const parsed = createLotSchema.parse({
      ...LIVE_LOT,
      timerKind: 'OPENING',
      durationValue: 2,
      durationUnit: 'DAYS',
      antiSnipeSec: 600,
      noBidTimeoutSec: undefined,
    });
    expect(lotDurationSec(parsed.durationValue, parsed.durationUnit)).toBe(2 * 86_400);
  });

  it('живая раздача требует тайм-аут без ставок', () => {
    const result = createLotSchema.safeParse({ ...LIVE_LOT, noBidTimeoutSec: null });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path.includes('noBidTimeoutSec'))).toBe(true);
    }
  });

  it('живая раздача длиннее 600 сек отклоняется', () => {
    const result = createLotSchema.safeParse({ ...LIVE_LOT, durationValue: 11 });
    expect(result.success).toBe(false);
  });

  it('живая раздача короче 30 сек отклоняется', () => {
    const result = createLotSchema.safeParse({ ...LIVE_LOT, durationValue: 0.4 });
    expect(result.success).toBe(false);
  });

  it('длинный лот допускает минуты («лоты любой длительности»)', () => {
    const result = createLotSchema.safeParse({
      ...LIVE_LOT,
      timerKind: 'OPENING',
      durationValue: 90,
      durationUnit: 'MINUTES',
    });
    expect(result.success).toBe(true);
  });

  it('длинный лот длиннее 14 дней отклоняется', () => {
    const result = createLotSchema.safeParse({
      ...LIVE_LOT,
      timerKind: 'OPENING',
      durationValue: 15,
      durationUnit: 'DAYS',
    });
    expect(result.success).toBe(false);
  });

  it('некорректные значения: отрицательная цена, дробный шаг, нулевой шаг', () => {
    expect(createLotSchema.safeParse({ ...LIVE_LOT, startPrice: -1 }).success).toBe(false);
    expect(createLotSchema.safeParse({ ...LIVE_LOT, step: 0 }).success).toBe(false);
    expect(createLotSchema.safeParse({ ...LIVE_LOT, step: 2.5 }).success).toBe(false);
    expect(createLotSchema.safeParse({ ...LIVE_LOT, antiSnipeSec: 7201 }).success).toBe(false);
  });
});

describe('createStandaloneLotSchema (#137)', () => {
  const LONG_LOT = {
    ...LIVE_LOT,
    timerKind: 'OPENING',
    durationValue: 2,
    durationUnit: 'DAYS',
    antiSnipeSec: 600,
    noBidTimeoutSec: undefined,
    itemId: 'item-1',
  };

  it('принимает длинный лот с явно выбранным предметом', () => {
    const parsed = createStandaloneLotSchema.parse(LONG_LOT);
    expect(parsed.itemId).toBe('item-1');
    expect(lotDurationSec(parsed.durationValue, parsed.durationUnit)).toBe(2 * 86_400);
  });

  it('требует предмет', () => {
    const result = createStandaloneLotSchema.safeParse({ ...LONG_LOT, itemId: '' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path.includes('itemId'))).toBe(true);
    }
  });

  it('наследует границы параметров лота по дропу', () => {
    expect(createStandaloneLotSchema.safeParse({ ...LONG_LOT, durationValue: 15 }).success).toBe(
      false,
    );
    expect(
      createStandaloneLotSchema.safeParse({
        ...LONG_LOT,
        timerKind: 'FIRST_BID',
        durationValue: 2,
        durationUnit: 'DAYS',
        noBidTimeoutSec: null,
      }).success,
    ).toBe(false);
  });
});

describe('lotDurationSec', () => {
  it('переводит минуты и дни в секунды', () => {
    expect(lotDurationSec(1, 'MINUTES')).toBe(60);
    expect(lotDurationSec(1.5, 'MINUTES')).toBe(90);
    expect(lotDurationSec(2, 'DAYS')).toBe(172_800);
  });
});

describe('suggestLotDefaults (план 6, п. 1)', () => {
  it('стартовая цена — рекомендованная цена предмета', () => {
    const defaults = suggestLotDefaults({ defaultStartPrice: 120 }, SETTINGS);
    expect(defaults).toMatchObject({
      startPrice: 120,
      step: 1,
      markupPct: 50,
      discountPct: 10,
      live: { durationValue: 1, durationUnit: 'MINUTES', antiSnipeSec: 30, noBidTimeoutSec: 120 },
      long: { durationValue: 2, durationUnit: 'DAYS', antiSnipeSec: 600 },
    });
  });

  it('без рекомендованной цены стартует с 0', () => {
    expect(suggestLotDefaults({ defaultStartPrice: null }, SETTINGS).startPrice).toBe(0);
  });

  it('90 секунд живой раздачи показываются как 1,5 минуты', () => {
    const defaults = suggestLotDefaults(
      { defaultStartPrice: null },
      { ...SETTINGS, liveDurationSec: 90 },
    );
    expect(defaults.live.durationValue).toBe(1.5);
  });
});

describe('createDropSchema', () => {
  it('требует предмет', () => {
    expect(createDropSchema.safeParse({}).success).toBe(false);
    expect(createDropSchema.safeParse({ itemId: 'i-1' }).success).toBe(true);
  });
});

/* ---------------- Ставки, баланс и анти-снайп (issue #94) ---------------- */

const baseLot: BidLotParams = {
  status: 'OPEN',
  startPrice: 100,
  step: 5,
  timerKind: 'OPENING',
  durationSec: 90,
  antiSnipeSec: 30,
  antiSnipeExtendSec: 600,
  targetRoles: ['DPS'],
  markupPct: 50,
  firstBidAt: null,
  endsAt: null,
};

describe('minBidAmount', () => {
  it('первая ставка — не ниже стартовой цены', () => {
    expect(minBidAmount(baseLot, null)).toBe(100);
  });
  it('следующая — не ниже текущей плюс шаг', () => {
    expect(minBidAmount(baseLot, 100)).toBe(105);
  });
});

describe('placeBidSchema', () => {
  it('принимает целую неотрицательную ставку', () => {
    expect(placeBidSchema.parse({ amount: 0 }).amount).toBe(0);
  });
  it('отклоняет дробную, отрицательную и нечисловую', () => {
    expect(placeBidSchema.safeParse({ amount: 1.5 }).success).toBe(false);
    expect(placeBidSchema.safeParse({ amount: -1 }).success).toBe(false);
    expect(placeBidSchema.safeParse({ amount: 'x' }).success).toBe(false);
  });
});

describe('isForeignBidder', () => {
  it('«Все» — без наценки никому', () => {
    expect(isForeignBidder(['ALL'], 'TANK')).toBe(false);
    expect(isForeignBidder(['ALL'], null)).toBe(false);
  });
  it('«чужая» роль и отсутствие роли — наценка', () => {
    expect(isForeignBidder(['DPS'], 'TANK')).toBe(true);
    expect(isForeignBidder(['DPS'], null)).toBe(true);
    expect(isForeignBidder(['DPS'], 'DPS')).toBe(false);
    expect(isForeignBidder(['DPS', 'TANK'], 'TANK')).toBe(false);
  });
});

describe('bidFullCost', () => {
  it('«родной» класс платит ставку без наценки', () => {
    expect(bidFullCost(100, 50, false)).toBe(100);
  });
  it('наценка округляется до целого вверх', () => {
    expect(bidFullCost(101, 50, true)).toBe(152); // 151,5 → 152
    expect(bidFullCost(100, 50, true)).toBe(150);
    expect(bidFullCost(7, 0, true)).toBe(7);
  });
  it('скидка за предпочитаемый предмет — от наценной цены, итог вверх (решение 18)', () => {
    // «родной» класс + скидка 10%: 105 → 94,5 → 95
    expect(bidFullCost(105, 10, false, 10)).toBe(95);
    // наценка 10% и скидка 10%: 100 → 110 → 99
    expect(bidFullCost(100, 10, true, 10)).toBe(99);
    // наценка 50%, скидка 33%: 101 → 151,5 → 101,505 → 102
    expect(bidFullCost(101, 50, true, 33)).toBe(102);
  });
  it('скидка 100% — предмет бесплатен', () => {
    expect(bidFullCost(100, 10, true, 100)).toBe(0);
    expect(bidFullCost(100, 0, false, 100)).toBe(0);
  });
  it('без скидки поведение прежнее', () => {
    expect(bidFullCost(101, 50, true, 0)).toBe(152);
    expect(bidFullCost(100, 0, false)).toBe(100);
  });
});

describe('снимок роли и предпочтения на момент создания лота (решение 18)', () => {
  const lotCreatedAt = new Date('2026-11-01T12:00:00Z');
  const changedAfter = new Date('2026-11-05T12:00:00Z');

  it('роль без смены — текущая; смена после создания лота — прежняя', () => {
    expect(
      roleAtLotCreation(
        { combatRole: 'TANK', prevCombatRole: 'DPS', combatRoleChangedAt: changedAfter },
        lotCreatedAt,
      ),
    ).toBe('DPS');
    expect(
      roleAtLotCreation(
        { combatRole: 'TANK', prevCombatRole: 'DPS', combatRoleChangedAt: changedAfter },
        new Date('2026-11-06T12:00:00Z'),
      ),
    ).toBe('TANK'); // лот создан после смены
    expect(
      roleAtLotCreation(
        { combatRole: 'HEALER', prevCombatRole: null, combatRoleChangedAt: null },
        lotCreatedAt,
      ),
    ).toBe('HEALER');
    // прежней роли нет — как игрок без роли (наценка)
    expect(
      roleAtLotCreation(
        { combatRole: 'DPS', prevCombatRole: null, combatRoleChangedAt: changedAfter },
        lotCreatedAt,
      ),
    ).toBeNull();
  });

  it('предпочтение без смены — текущее; смена после создания лота — прежнее', () => {
    expect(
      prefersItemAtLotCreation(
        {
          preferredItemId: 'item-2',
          prevPreferredItemId: 'item-1',
          preferredItemChangedAt: changedAfter,
        },
        lotCreatedAt,
        'item-1',
      ),
    ).toBe(true);
    expect(
      prefersItemAtLotCreation(
        {
          preferredItemId: 'item-2',
          prevPreferredItemId: 'item-1',
          preferredItemChangedAt: changedAfter,
        },
        lotCreatedAt,
        'item-2',
      ),
    ).toBe(false);
    expect(
      prefersItemAtLotCreation(
        {
          preferredItemId: null,
          prevPreferredItemId: 'item-1',
          preferredItemChangedAt: changedAfter,
        },
        lotCreatedAt,
        'item-1',
      ),
    ).toBe(true); // снятие после создания лота не отнимает скидку
    expect(
      prefersItemAtLotCreation(
        { preferredItemId: 'item-1', prevPreferredItemId: null, preferredItemChangedAt: null },
        lotCreatedAt,
        'item-1',
      ),
    ).toBe(true);
  });

  it('архибосс-желание: без смены — текущее, смена после создания лота — прежнее (#208)', () => {
    expect(
      prefersArchbossItemAtLotCreation(
        {
          preferredArchbossItemId: 'arch-2',
          prevPreferredArchbossItemId: 'arch-1',
          preferredArchbossItemChangedAt: changedAfter,
        },
        lotCreatedAt,
        'arch-1',
      ),
    ).toBe(true);
    expect(
      prefersArchbossItemAtLotCreation(
        {
          preferredArchbossItemId: 'arch-2',
          prevPreferredArchbossItemId: 'arch-1',
          preferredArchbossItemChangedAt: changedAfter,
        },
        lotCreatedAt,
        'arch-2',
      ),
    ).toBe(false);
    expect(
      prefersArchbossItemAtLotCreation(
        {
          preferredArchbossItemId: null,
          prevPreferredArchbossItemId: null,
          preferredArchbossItemChangedAt: null,
        },
        lotCreatedAt,
        'arch-1',
      ),
    ).toBe(false);
    expect(
      prefersArchbossItemAtLotCreation(
        {
          preferredArchbossItemId: 'arch-1',
          prevPreferredArchbossItemId: null,
          preferredArchbossItemChangedAt: null,
        },
        lotCreatedAt,
        'arch-1',
      ),
    ).toBe(true);
  });
});

describe('кулдаун смены роли и предпочитаемого предмета (план 2.5, решение 18)', () => {
  const now = new Date('2026-11-10T12:00:00Z');
  it('первое изменение (поле никогда не менялось) — сразу', () => {
    expect(canChangeProfileField(null, 14, now)).toBe(true);
  });
  it('не чаще раза в cooldownDays, у каждого поля свой отсчёт', () => {
    const changed = new Date('2026-11-01T12:00:00Z'); // 9 дней назад
    expect(canChangeProfileField(changed, 14, now)).toBe(false);
    expect(canChangeProfileField(new Date('2026-10-27T12:00:00Z'), 14, now)).toBe(true); // ровно 14 дней
    expect(canChangeProfileField(changed, 7, now)).toBe(true); // другой интервал настройки
  });
});

describe('hasAvailableBalance', () => {
  it('полная стоимость и заморозка по другим лотам не выше баланса', () => {
    expect(hasAvailableBalance(200, 50, 150)).toBe(true); // ровно граница
    expect(hasAvailableBalance(200, 50, 151)).toBe(false);
    expect(hasAvailableBalance(100, 0, 100)).toBe(true);
    expect(hasAvailableBalance(-10, 0, 1)).toBe(false);
  });
});

describe('frozenAmount (кошелёк, issue #81, план 6 п. 5)', () => {
  const bid = (id: string, memberId: string, amount: number, fullCost: number) => ({
    id,
    memberId,
    amount,
    fullCost,
  });
  it('без ставок и без лидерства заморозка нулевая', () => {
    expect(frozenAmount('me', [{ id: 'a', bids: [] }])).toBe(0);
    expect(frozenAmount('me', [{ id: 'a', bids: [bid('b1', 'other', 100, 110)] }])).toBe(0);
  });
  it('учитывается только ведущая ставка лота, а не вся история', () => {
    // собственная ставка повышена: старая 50 (55) исключена, ведёт 80 (88)
    const lot = { id: 'a', bids: [bid('b1', 'me', 50, 55), bid('b2', 'me', 80, 88)] };
    expect(frozenAmount('me', [lot])).toBe(88);
  });
  it('несколько лотов суммируются; наценка уже внутри fullCost', () => {
    expect(
      frozenAmount('me', [
        { id: 'a', bids: [bid('b1', 'me', 100, 110)] }, // +10% наценки
        { id: 'b', bids: [bid('b2', 'me', 200, 180)] }, // скидка предпочитаемого
        { id: 'c', bids: [bid('b3', 'other', 300, 300)] }, // не ведёт
      ]),
    ).toBe(290);
  });
  it('перебитая собственная ставка исключается — ведёт другой игрок', () => {
    const outbid = { id: 'a', bids: [bid('b1', 'me', 50, 55), bid('b2', 'other', 60, 66)] };
    expect(frozenAmount('me', [outbid])).toBe(0);
    expect(frozenAmount('other', [outbid])).toBe(66);
  });
});

describe('checkBidAllowed', () => {
  const now = new Date('2026-11-09T20:00:00Z');
  it('отклоняет ставки на закрытый и отменённый лот', () => {
    expect(checkBidAllowed({ ...baseLot, status: 'CLOSED' }, null, 100, now)).toBe('LOT_NOT_OPEN');
    expect(checkBidAllowed({ ...baseLot, status: 'CANCELLED' }, null, 100, now)).toBe(
      'LOT_NOT_OPEN',
    );
    // «Ожидает выдачи»: торги окончены — ставки прекращаются (#388)
    expect(checkBidAllowed({ ...baseLot, status: 'PENDING_HANDOFF' }, null, 100, now)).toBe(
      'LOT_NOT_OPEN',
    );
  });
  it('ставка ровно в момент окончания уже не принимается', () => {
    const endsAt = new Date('2026-11-09T20:00:00Z');
    expect(checkBidAllowed({ ...baseLot, endsAt }, null, 100, now)).toBe('LOT_ENDED');
    expect(
      checkBidAllowed({ ...baseLot, endsAt: new Date(now.getTime() + 1) }, null, 100, now),
    ).toBeNull();
  });
  it('живая раздача до первой ставки принимает ставку без торгового таймера', () => {
    const live: BidLotParams = { ...baseLot, timerKind: 'FIRST_BID', endsAt: null };
    expect(checkBidAllowed(live, null, 100, now)).toBeNull();
  });
  it('ставка ниже минимальной отклоняется', () => {
    expect(checkBidAllowed(baseLot, null, 99, now)).toBe('BID_TOO_LOW');
    expect(checkBidAllowed(baseLot, 100, 104, now)).toBe('BID_TOO_LOW');
    expect(checkBidAllowed(baseLot, 100, 105, now)).toBeNull();
  });
});

describe('endsAtAfterBid', () => {
  const now = new Date('2026-11-09T20:00:00Z');
  it('первая ставка живой раздачи запускает таймер длительностью лота', () => {
    const live: BidLotParams = { ...baseLot, timerKind: 'FIRST_BID', endsAt: null };
    expect(endsAtAfterBid(live, now)?.getTime()).toBe(now.getTime() + 90_000);
  });
  it('последующие ставки живой раздачи не сдвигают окончание вне окна анти-снайпа', () => {
    const endsAt = new Date(now.getTime() + 60_000);
    const live: BidLotParams = {
      ...baseLot,
      timerKind: 'FIRST_BID',
      firstBidAt: now,
      endsAt,
    };
    expect(endsAtAfterBid(live, now)).toBe(endsAt);
  });
  it('ставка в окне анти-снайпа задаёт продление от времени ставки', () => {
    const endsAt = new Date(now.getTime() + 60_000);
    const lot: BidLotParams = {
      ...baseLot,
      antiSnipeSec: 600,
      antiSnipeExtendSec: 600,
      endsAt,
    };
    expect(endsAtAfterBid(lot, now)?.getTime()).toBe(now.getTime() + 600_000);
  });
  it('точная граница окна продлевает, за её пределами — нет', () => {
    const endsAt = new Date(now.getTime() + 30_000); // ровно окно 30 сек
    expect(endsAtAfterBid({ ...baseLot, endsAt }, now)?.getTime()).toBe(now.getTime() + 600_000);
    const outside = new Date(now.getTime() + 30_001);
    expect(endsAtAfterBid({ ...baseLot, endsAt: outside }, now)).toBe(outside);
  });
  it('окно 0 отключает продление', () => {
    const endsAt = new Date(now.getTime() + 5_000);
    expect(endsAtAfterBid({ ...baseLot, antiSnipeSec: 0, endsAt }, now)).toBe(endsAt);
  });
  it('применяет анти-снайп к длинному лоту, не меняя окончание вне окна', () => {
    const endsAt = new Date(now.getTime() + 60_000);
    const longLot: BidLotParams = {
      ...baseLot,
      timerKind: 'OPENING',
      antiSnipeSec: 600,
      antiSnipeExtendSec: 600,
      endsAt,
    };
    expect(endsAtAfterBid(longLot, now)?.getTime()).toBe(now.getTime() + 600_000);
    const outsideWindow = new Date(now.getTime() + 600_001);
    expect(endsAtAfterBid({ ...longLot, endsAt: outsideWindow }, now)).toBe(outsideWindow);
  });
});

describe('lotExpired и winningBid (issue #95)', () => {
  const createdAt = new Date('2026-11-09T20:00:00Z');

  it('длинный лот истекает ровно в endsAt', () => {
    const endsAt = new Date(createdAt.getTime() + 86_400_000);
    const lot = {
      timerKind: 'OPENING' as const,
      endsAt,
      firstBidAt: null,
      noBidTimeoutSec: null,
      createdAt,
    };
    expect(lotExpired(lot, new Date(endsAt.getTime() - 1))).toBe(false);
    expect(lotExpired(lot, endsAt)).toBe(true);
  });

  it('живая раздача без ставок истекает по тайм-ауту от создания', () => {
    const lot = {
      timerKind: 'FIRST_BID' as const,
      endsAt: null,
      firstBidAt: null,
      noBidTimeoutSec: 120,
      createdAt,
    };
    expect(lotExpired(lot, new Date(createdAt.getTime() + 119_999))).toBe(false);
    expect(lotExpired(lot, new Date(createdAt.getTime() + 120_000))).toBe(true);
  });

  it('живая раздача после первой ставки истекает по endsAt, а не по тайм-ауту', () => {
    const endsAt = new Date(createdAt.getTime() + 90_000);
    const lot = {
      timerKind: 'FIRST_BID' as const,
      endsAt,
      firstBidAt: createdAt,
      noBidTimeoutSec: 120,
      createdAt,
    };
    expect(lotExpired(lot, new Date(createdAt.getTime() + 89_999))).toBe(false);
    expect(lotExpired(lot, endsAt)).toBe(true);
  });

  it('длинный лот без endsAt не считается истёкшим', () => {
    const lot = {
      timerKind: 'OPENING' as const,
      endsAt: null,
      firstBidAt: null,
      noBidTimeoutSec: null,
      createdAt,
    };
    expect(lotExpired(lot, new Date(createdAt.getTime() + 999_999_999))).toBe(false);
  });

  it('победитель — автор максимальной ставки; пустой лот без победителя', () => {
    expect(winningBid([])).toBeNull();
    const bids = [
      { memberId: 'a', amount: 100 },
      { memberId: 'b', amount: 150 },
      { memberId: 'c', amount: 120 },
    ];
    expect(winningBid(bids)).toMatchObject({ memberId: 'b', amount: 150 });
  });
});

describe('Ручное управление лотом (issue #96, план 6, п. 8)', () => {
  const now = new Date('2027-03-03T18:00:00Z');
  const endsAt = new Date('2027-03-03T18:01:00Z');

  it('продлить можно только действующий лот с идущим таймером', () => {
    expect(checkLotExtendAllowed({ status: 'OPEN', endsAt }, now)).toBeNull();
    expect(checkLotExtendAllowed({ status: 'CLOSED', endsAt }, now)).toBe('LOT_NOT_OPEN');
    expect(checkLotExtendAllowed({ status: 'CANCELLED', endsAt }, now)).toBe('LOT_NOT_OPEN');
    // живая раздача до первой ставки — торгового таймера нет
    expect(checkLotExtendAllowed({ status: 'OPEN', endsAt: null }, now)).toBe('TIMER_NOT_STARTED');
    // истёкший лот закрывает обработчик — продлевать поздно
    expect(checkLotExtendAllowed({ status: 'OPEN', endsAt }, endsAt)).toBe('LOT_ENDING');
    expect(checkLotExtendAllowed({ status: 'OPEN', endsAt }, new Date(endsAt.getTime() + 1))).toBe(
      'LOT_ENDING',
    );
  });

  it('продление прибавляется к текущему окончанию', () => {
    expect(extendedEndsAt(endsAt, 60).getTime()).toBe(endsAt.getTime() + 60_000);
  });

  it('схема продления требует длительность и непустую причину', () => {
    expect(
      extendLotSchema.safeParse({ extendSec: 60, comment: '  нужна пара минут  ' }).success,
    ).toBe(true);
    expect(extendLotSchema.safeParse({ extendSec: 60, comment: '  ' }).success).toBe(false);
    expect(extendLotSchema.safeParse({ extendSec: 0, comment: 'причина' }).success).toBe(false);
    expect(extendLotSchema.safeParse({ extendSec: 60 }).success).toBe(false);
  });

  it('отмена и досрочное завершение требуют причину', () => {
    expect(cancelLotSchema.safeParse({ comment: 'предмет ошибочный' }).success).toBe(true);
    expect(cancelLotSchema.safeParse({ comment: '' }).success).toBe(false);
    expect(cancelLotSchema.safeParse({}).success).toBe(false);
  });

  it('ручной победитель: requestId, получатель, цена от 0 и причина', () => {
    const ok = {
      requestId: '00000000-0000-4000-8000-000000000000',
      winnerId: 'member-1',
      price: 0,
      comment: 'отдаём бесплатно',
    };
    expect(assignWinnerSchema.safeParse(ok).success).toBe(true);
    expect(assignWinnerSchema.safeParse({ ...ok, price: -1 }).success).toBe(false);
    expect(assignWinnerSchema.safeParse({ ...ok, winnerId: '' }).success).toBe(false);
    expect(assignWinnerSchema.safeParse({ ...ok, requestId: 'не-uuid' }).success).toBe(false);
    expect(assignWinnerSchema.safeParse({ ...ok, comment: '  ' }).success).toBe(false);
  });
});

describe('Перезапуск лота (#386, план 6, п. 3 и 8)', () => {
  const now = new Date('2027-03-03T18:00:00Z');
  const createdAt = new Date('2027-03-03T17:00:00Z');
  const terms = { startPrice: 100, step: 5, antiSnipeSec: 30, antiSnipeExtendSec: 30 };
  /** Живая раздача на 90 сек: первая ставка в 17:59:30, продлений не было. */
  const live = {
    ...terms,
    status: 'OPEN' as const,
    timerKind: 'FIRST_BID' as const,
    durationSec: 90,
    noBidTimeoutSec: 120,
    firstBidAt: new Date('2027-03-03T17:59:30Z'),
    endsAt: new Date('2027-03-03T18:01:00Z'),
    createdAt,
  };
  /** Длинный лот на сутки: открыт в 17:00, до конца ещё 23 часа. */
  const long = {
    ...terms,
    status: 'OPEN' as const,
    timerKind: 'OPENING' as const,
    durationSec: 86_400,
    noBidTimeoutSec: null,
    firstBidAt: new Date('2027-03-03T17:30:00Z'),
    endsAt: new Date('2027-03-04T17:00:00Z'),
    createdAt,
  };

  it('схема требует непустую причину', () => {
    expect(restartLotSchema.safeParse({ comment: '  договорились переиграть ' }).success).toBe(
      true,
    );
    expect(restartLotSchema.safeParse({ comment: '  ' }).success).toBe(false);
    expect(restartLotSchema.safeParse({}).success).toBe(false);
  });

  it('перезапуск допустим только действующему лоту с неистёкшими торгами', () => {
    expect(checkLotRestartAllowed(live, now)).toBeNull();
    expect(checkLotRestartAllowed(long, now)).toBeNull();
    expect(checkLotRestartAllowed({ ...live, status: 'CLOSED' }, now)).toBe('LOT_NOT_OPEN');
    expect(checkLotRestartAllowed({ ...live, status: 'CANCELLED' }, now)).toBe('LOT_NOT_OPEN');
    // истёкший лот закрывает обработчик — исход уже определён
    expect(checkLotRestartAllowed(live, live.endsAt)).toBe('LOT_ENDING');
    expect(checkLotRestartAllowed({ ...live, endsAt: new Date(now.getTime() - 1) }, now)).toBe(
      'LOT_ENDING',
    );
  });

  it('живая раздача, ещё ждущая первую ставку, перезапускается, пока не истёк тайм-аут', () => {
    const waiting = { ...live, firstBidAt: null, endsAt: null };
    expect(checkLotRestartAllowed(waiting, new Date(createdAt.getTime() + 119_999))).toBeNull();
    expect(checkLotRestartAllowed(waiting, new Date(createdAt.getTime() + 120_000))).toBe(
      'LOT_ENDING',
    );
  });

  it('длинный лот отсчитывает исходную длительность от перезапуска', () => {
    const timers = restartedLotTimers(long, now);
    expect(timers.firstBidAt).toBeNull();
    expect(timers.endsAt!.getTime()).toBe(now.getTime() + 86_400_000);
    expect(timers.roundStartedAt).toBe(now);
  });

  it('живая раздача снова ждёт первую ставку: продление и анти-снайп сброшены', () => {
    expect(restartedLotTimers(live, now)).toEqual({
      firstBidAt: null,
      endsAt: null,
      roundStartedAt: now,
    });
  });

  it('после перезапуска первая ставка принимается от стартовой цены и запускает таймер', () => {
    const restartedLive = { ...live, ...restartedLotTimers(live, now) };
    expect(checkBidAllowed(restartedLive, null, 100, now)).toBeNull();
    expect(checkBidAllowed(restartedLive, null, 99, now)).toBe('BID_TOO_LOW');
    expect(endsAtAfterBid(restartedLive, now)!.getTime()).toBe(now.getTime() + 90_000);
    // длинный лот: ставка вне окна анти-снайпа окончание не сдвигает
    const restartedLong = { ...long, ...restartedLotTimers(long, now) };
    expect(endsAtAfterBid(restartedLong, now)).toBe(restartedLong.endsAt);
    // …а в окне — отсчитывает продление от времени принятой ставки
    const nearEnd = new Date(restartedLong.endsAt!.getTime() - 10_000);
    expect(endsAtAfterBid(restartedLong, nearEnd)!.getTime()).toBe(
      nearEnd.getTime() + restartedLong.antiSnipeExtendSec * 1000,
    );
  });

  it('тайм-аут без ставок считается от начала раунда, а не от даты создания', () => {
    const waiting = { ...live, ...restartedLotTimers(live, now) };
    // создание давно позади: без якоря раунда лот был бы уже просрочен
    expect(lotExpired({ ...waiting, roundStartedAt: null }, now)).toBe(true);
    expect(lotExpired(waiting, new Date(now.getTime() + 119_999))).toBe(false);
    expect(lotExpired(waiting, new Date(now.getTime() + 120_000))).toBe(true);
  });
});

describe('«Ожидает выдачи» и подтверждение выдачи (#388, решение 28)', () => {
  const at = new Date('2026-12-04T12:00:00Z');
  const award = {
    winnerId: 'm-1',
    finalPrice: 120,
    markupPct: 0,
    discountPct: 10,
    handedOffAt: null as Date | null,
    handedOffBy: null as { nickname: string } | null,
    handedOffByAdmin: false,
  };

  it('статус различим: «Ожидает выдачи» между открытым и завершённым', () => {
    expect(LOT_STATUS_LABELS.PENDING_HANDOFF).toBe('Ожидает выдачи');
    expect(LOT_STATUS_LABELS.CLOSED).toBe('Завершён');
    expect(LOT_STATUS_LABELS.CANCELLED).toBe('Отменён');
  });

  it('после окончания торгов лот с победителем ждёт выдачи, без победителя — завершён', () => {
    const winner = { memberId: 'm-1' };
    expect(statusAfterTradingEnded({ winner, reason: 'EXPIRED' })).toBe('PENDING_HANDOFF');
    expect(statusAfterTradingEnded({ winner, reason: 'EARLY' })).toBe('PENDING_HANDOFF');
    expect(statusAfterTradingEnded({ winner, reason: 'ASSIGNED' })).toBe('PENDING_HANDOFF');
    expect(statusAfterTradingEnded({ winner: null, reason: 'EXPIRED' })).toBe('CLOSED');
    expect(statusAfterTradingEnded({ winner: null, reason: 'CANCELLED' })).toBe('CANCELLED');
    expect(statusAfterTradingEnded({ winner, reason: 'CANCELLED' })).toBe('CANCELLED');
  });

  it('вкладка «Завершённые»: ожидающие выдачи первыми, дальше новые сверху', () => {
    const row = (id: string, status: 'PENDING_HANDOFF' | 'CLOSED', createdAt: string) => ({
      id,
      status,
      createdAt,
    });
    const rows = [
      row('old-await', 'PENDING_HANDOFF', '2026-11-01T00:00:00Z'),
      row('new-done', 'CLOSED', '2026-12-04T00:00:00Z'),
      row('new-await', 'PENDING_HANDOFF', '2026-12-03T00:00:00Z'),
      row('old-done', 'CLOSED', '2026-11-30T00:00:00Z'),
    ].sort(compareFinishedLots);
    expect(rows.map((lot) => lot.id)).toEqual(['new-await', 'old-await', 'new-done', 'old-done']);
  });

  it('подтвердить выдачу можно только лоту в ожидании и только его получателю', () => {
    const awaiting = { status: 'PENDING_HANDOFF' as const, award: { winnerId: 'm-1' } };
    expect(checkLotHandoffAllowed(awaiting, 'm-1')).toBeNull();
    expect(checkLotHandoffAllowed(awaiting, 'm-2')).toBe('RECIPIENT_CHANGED');
    // отменённый не меняется, действующий ещё торгуется
    expect(checkLotHandoffAllowed({ ...awaiting, status: 'CANCELLED' }, 'm-1')).toBe(
      'LOT_CANCELLED',
    );
    expect(checkLotHandoffAllowed({ ...awaiting, status: 'OPEN' }, 'm-1')).toBe('LOT_TRADING');
    // завершённый без победителя; завершённый без отметки — исторические данные
    expect(checkLotHandoffAllowed({ status: 'CLOSED', award: null }, 'm-1')).toBe('NO_WINNER');
    expect(checkLotHandoffAllowed({ ...awaiting, status: 'CLOSED' }, 'm-1')).toBe(
      'LOT_NOT_AWAITING',
    );
    // получатель проверяется раньше статуса: подтверждение прежнего не засчитывается за нового
    expect(checkLotHandoffAllowed({ ...awaiting, status: 'CLOSED' }, 'm-2')).toBe(
      'RECIPIENT_CHANGED',
    );
  });

  it('повтор подтверждения узнаётся по отметке о передаче тому же получателю', () => {
    const delivered = { winnerId: 'm-1', handedOffAt: at as Date | null };
    expect(isLotHandoffConfirmed({ status: 'CLOSED', award: delivered }, 'm-1')).toBe(true);
    // уже выдан другому — не повтор
    expect(isLotHandoffConfirmed({ status: 'CLOSED', award: delivered }, 'm-2')).toBe(false);
    // ещё ждёт выдачи; завершён до появления отметки
    expect(isLotHandoffConfirmed({ status: 'PENDING_HANDOFF', award: delivered }, 'm-1')).toBe(
      false,
    );
    expect(
      isLotHandoffConfirmed(
        { status: 'CLOSED', award: { ...delivered, handedOffAt: null } },
        'm-1',
      ),
    ).toBe(false);
  });

  it('запрос называет получателя', () => {
    expect(confirmLotHandoffSchema.safeParse({ winnerId: 'm-1' }).success).toBe(true);
    expect(confirmLotHandoffSchema.safeParse({}).success).toBe(false);
    expect(confirmLotHandoffSchema.safeParse({ winnerId: '' }).success).toBe(false);
  });

  it('строка выдачи: отметка о передаче берётся из записи и не выдумывается', () => {
    const winner = { nickname: 'Воин' };
    // ожидает выдачи
    expect(lotAwardRow(winner, award)).toMatchObject({
      memberId: 'm-1',
      memberName: 'Воин',
      finalPrice: 120,
      handedOffAt: null,
      handedOffBy: null,
    });
    // подтверждена членом гильдии
    expect(
      lotAwardRow(winner, { ...award, handedOffAt: at, handedOffBy: { nickname: 'Офицер' } }),
    ).toMatchObject({ handedOffAt: at.toISOString(), handedOffBy: 'Офицер' });
    // резервным админом без Member
    expect(
      lotAwardRow(winner, { ...award, handedOffAt: at.toISOString(), handedOffByAdmin: true }),
    ).toMatchObject({ handedOffAt: at.toISOString(), handedOffBy: ADMIN_DISPLAY_NAME });
  });
});
