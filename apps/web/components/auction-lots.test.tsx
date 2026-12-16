import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuctionListRow, AuctionLiveState } from '@dkp/shared';
import { AuctionLots } from './auction-lots';
import { api } from '../lib/api';
import { useAuctionLot } from '../lib/use-auction-lot';

vi.mock('../lib/api', () => ({ api: vi.fn() }));
vi.mock('../lib/use-auction-lot', () => ({ useAuctionLot: vi.fn() }));

const row = (overrides: Partial<AuctionListRow> = {}): AuctionListRow => ({
  id: 'a-1',
  status: 'OPEN',
  itemId: 'i-1',
  itemName: 'Клинок рассвета',
  property: null,
  rarity: 'Легендарный',
  targetRoles: ['DPS'],
  startPrice: 100,
  step: 5,
  markupPct: 50,
  discountPct: 10,
  myPreferred: false,
  timerKind: 'FIRST_BID',
  antiSnipeSec: 30,
  antiSnipeExtendSec: 30,
  noBidTimeoutSec: 120,
  firstBidAt: '2026-11-10T18:00:00.000Z',
  endsAt: '2026-11-10T18:01:30.000Z',
  createdAt: '2026-11-10T17:59:00.000Z',
  topBid: { memberId: 'm-2', memberName: 'Целитель', amount: 150, fullCost: 150 },
  myBid: { amount: 100, leading: false },
  winner: null,
  ...overrides,
});

/** Страница списка лотов — ответ /auctions (#389): строки и общее число вкладки. */
const page = (entries: AuctionListRow[]) => ({ entries, total: entries.length });

/** Победитель определён, предмет ждёт выдачи (issue #388). */
const AWARDED: AuctionListRow['winner'] = {
  memberId: 'm-2',
  memberName: 'Целитель',
  finalPrice: 225,
  markupPct: 50,
  discountPct: 0,
  handedOffAt: null,
  handedOffBy: null,
};

/** Выдача подтверждена: автор и время известны. */
const HANDED_OFF: AuctionListRow['winner'] = {
  ...AWARDED,
  handedOffAt: '2026-11-10T19:00:00.000Z',
  handedOffBy: 'Глава',
};

const state = (overrides: Partial<AuctionLiveState> = {}): AuctionLiveState => ({
  lot: {
    id: 'a-1',
    status: 'OPEN',
    property: null,
    startPrice: 100,
    step: 5,
    timerKind: 'FIRST_BID',
    durationSec: 90,
    antiSnipeSec: 30,
    antiSnipeExtendSec: 30,
    noBidTimeoutSec: 120,
    markupPct: 50,
    discountPct: 10,
    firstBidAt: '2026-11-10T18:00:00.000Z',
    endsAt: '2026-11-10T18:01:30.000Z',
    createdAt: '2026-11-10T17:59:00.000Z',
  },
  winner: null,
  bids: [
    {
      id: 'b-1',
      auctionId: 'a-1',
      memberId: 'm-1',
      memberName: 'Воин',
      amount: 100,
      fullCost: 150,
      markupPct: 50,
      discountPct: 0,
      createdAt: '2026-11-10T18:00:01.000Z',
    },
    {
      id: 'b-2',
      auctionId: 'a-1',
      memberId: 'm-2',
      memberName: 'Целитель',
      amount: 150,
      fullCost: 150,
      markupPct: 0,
      discountPct: 0,
      createdAt: '2026-11-10T18:00:20.000Z',
    },
  ],
  serverTime: '2026-11-10T18:00:30.000Z',
  ...overrides,
});

beforeEach(() => {
  // jsdom не умеет <dialog>.showModal — общий полифилл как в соседних тестах
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.mocked(useAuctionLot).mockReturnValue({
    state: null,
    connection: { status: 'connecting' },
    rejoin: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('открывает указанный в ссылке лот, даже если его нет на текущей странице', async () => {
  const linked = row({
    id: 'a-linked',
    itemName: 'Награда из уведомления',
    status: 'PENDING_HANDOFF',
    winner: AWARDED,
  });
  window.history.replaceState(null, '', '/auction?lot=a-linked');
  vi.mocked(api).mockImplementation(async (path) =>
    path === '/auctions/a-linked' ? linked : page([]),
  );
  render(<AuctionLots viewerMemberId="m-2" viewerRole={null} />);
  expect(await screen.findByText('Лот: Награда из уведомления')).toBeTruthy();
  expect(vi.mocked(api)).toHaveBeenCalledWith('/auctions/a-linked');
});

describe('AuctionLots: список (issue #98)', () => {
  it('обновляет отсчёт каждую секунду, учитывает продление и показывает итог из среза', async () => {
    vi.mocked(api).mockResolvedValue(page([row()]));
    const snapshot = state();
    const connection = { status: 'live' } as const;
    const rejoin = vi.fn();
    vi.mocked(useAuctionLot).mockReturnValue({ state: snapshot, connection, rejoin });
    const view = <AuctionLots viewerMemberId="m-1" viewerRole="DPS" />;
    const { rerender } = render(view);
    const open = await screen.findByRole('button', { name: 'Открыть' });
    vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
    fireEvent.click(open);

    expect(screen.getByText('До конца торгов: 01:00')).toBeDefined();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByText('До конца торгов: 00:59')).toBeDefined();

    const extended = { ...snapshot.lot, endsAt: '2026-11-10T18:02:00.000Z' };
    vi.mocked(useAuctionLot).mockReturnValue({
      state: { ...snapshot, lot: extended },
      connection,
      rejoin,
    });
    rerender(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);
    expect(screen.getByText('До конца торгов: 01:29')).toBeDefined();
    act(() => vi.advanceTimersByTime(90_000));
    expect(screen.getByText('До конца торгов: 00:00')).toBeDefined();

    vi.mocked(useAuctionLot).mockReturnValue({
      state: { ...snapshot, lot: { ...extended, status: 'PENDING_HANDOFF' }, winner: AWARDED },
      connection,
      rejoin,
    });
    rerender(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);
    expect(screen.getByText(/Торги окончены: победитель/)).toBeDefined();
    expect(screen.queryByText(/До конца торгов/)).toBeNull();
  });

  it('открытые лоты с ведущей ставкой и автором; пустой список — пояснение', async () => {
    vi.mocked(api).mockImplementation(async (path: string) =>
      path === '/auctions?status=OPEN&limit=20&offset=0' ? page([row()]) : page([]),
    );
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);

    expect(await screen.findByText('Клинок рассвета')).toBeDefined();
    expect(screen.getByText('150 ДКП')).toBeDefined();
    expect(screen.getByText('ведёт Целитель')).toBeDefined();

    fireEvent.click(screen.getByRole('tab', { name: 'Завершённые' }));
    await screen.findByText('Завершённых лотов пока нет.');
  });

  it('карточка лота: параметры, родной класс, история ставок и форма', async () => {
    vi.mocked(api).mockResolvedValue(page([row()]));
    vi.mocked(useAuctionLot).mockReturnValue({
      state: state(),
      connection: { status: 'live' },
      rejoin: vi.fn(),
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));

    expect(await screen.findByText('Лот: Клинок рассвета')).toBeDefined();
    expect(screen.getByText('Стартовая цена')).toBeDefined();
    expect(screen.getByText('100 ДКП')).toBeDefined();
    expect(screen.getByText('Шаг ставки')).toBeDefined();
    expect(screen.getByText('5 ДКП')).toBeDefined();
    expect(screen.getByText(/родной вам/)).toBeDefined();
    // история — свежие сверху
    const cells = screen.getAllByRole('cell');
    expect(cells.some((cell) => cell.textContent === 'Целитель')).toBe(true);
    expect(
      screen.getByText(
        (_, el) => el?.textContent === 'Текущая ставка: 150 ДКП — Целитель' && el.tagName === 'DIV',
      ),
    ).toBeDefined();
    // форма: минимум от живой ведущей, итог с наценкой для «чужого»
    expect(screen.getByText('Ваша ставка (мин. 155 ДКП)')).toBeDefined();
    expect(screen.getByText('Сделать ставку')).toBeDefined();
  });

  it('чужой класс: подсказка наценки и полная стоимость у формы', async () => {
    vi.mocked(api).mockResolvedValue(page([row()]));
    vi.mocked(useAuctionLot).mockReturnValue({
      state: state(),
      connection: { status: 'live' },
      rejoin: vi.fn(),
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="HEALER" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
    expect(screen.getByText(/чужой \(наценка \+50%\)/)).toBeDefined();
    // 155 * 1.5 = 233 (округление вверх)
    expect(await screen.findByText(/233 ДКП/)).toBeDefined();
  });

  it('без Member форма скрыта пояснением', async () => {
    vi.mocked(api).mockResolvedValue(page([row()]));
    render(<AuctionLots viewerMemberId={null} viewerRole={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
    expect(
      screen.getByText('Ставки доступны членам гильдии с привязанным профилем.'),
    ).toBeDefined();
    expect(screen.queryByText('Сделать ставку')).toBeNull();
  });

  it('ставка отправляется; ошибка сервера показывается', async () => {
    let posted = 0;
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/auctions/a-1/bids' && init?.method === 'POST') {
        posted += 1;
        if (posted === 1) {
          // конкурентная ставка между вводом и отправкой — сервер отвергает
          throw Object.assign(new Error('API'), {
            status: 400,
            body: { message: 'Минимальная ставка — 155' },
          });
        }
        return { bid: { id: 'b-3' }, endsAt: null };
      }
      return page([row()]);
    });
    vi.mocked(useAuctionLot).mockReturnValue({
      state: state(),
      connection: { status: 'live' },
      rejoin: vi.fn(),
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));

    const input = screen.getByLabelText('Сумма ставки');
    fireEvent.change(input, { target: { value: '160' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сделать ставку' }));
    expect(await screen.findByText('Минимальная ставка — 155')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Сделать ставку' }));
    await waitFor(() =>
      expect(vi.mocked(api)).toHaveBeenCalledWith(
        '/auctions/a-1/bids',
        expect.objectContaining({ method: 'POST', body: '{"amount":160}' }),
      ),
    );
  });

  it('после принятой ставки обновляет время окончания в списке', async () => {
    let listing = row({ firstBidAt: null, endsAt: null });
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/auctions/a-1/bids') {
        listing = row({
          firstBidAt: '2026-11-10T18:00:00.000Z',
          endsAt: '2026-11-10T18:01:30.000Z',
        });
        return { endsAt: listing.endsAt };
      }
      return page([listing]);
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));

    fireEvent.click(screen.getByRole('button', { name: 'Сделать ставку' }));

    expect(await screen.findByText(/Кому нужна: ДД · до /)).toBeDefined();
  });

  it('до среза закрытого лота показывает загрузку результата', async () => {
    vi.mocked(api).mockResolvedValue(page([row({ status: 'CLOSED' })]));
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
    expect(await screen.findByText('Загрузка результата…')).toBeDefined();
    expect(screen.queryByText(/Торги завершены без победителя/)).toBeNull();
  });

  it('завершённый лот показывает победителя, формы нет', async () => {
    vi.mocked(api).mockResolvedValue(
      page([
        row({
          status: 'CLOSED',
          topBid: null,
          myBid: null,
          // закрыт до появления отметки выдачи: автор и время не выдумываются
          winner: { ...AWARDED, handedOffAt: null, handedOffBy: null },
          endsAt: '2026-11-10T18:01:31.000Z',
        }),
      ]),
    );
    vi.mocked(useAuctionLot).mockReturnValue({
      state: state({
        lot: { ...state().lot, status: 'CLOSED', endsAt: '2026-11-10T18:01:31.000Z' },
        winner: { ...AWARDED, handedOffAt: null, handedOffBy: null },
      }),
      connection: { status: 'live' },
      rejoin: vi.fn(),
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));

    expect(await screen.findByText(/получил Целитель/)).toBeDefined();
    expect(screen.getAllByText(/225 ДКП/).length).toBeGreaterThan(0);
    expect(screen.queryByText('Сделать ставку')).toBeNull();
  });
});

describe('AuctionLots: создание лота вне ивента (#137)', () => {
  it('кнопка «Создать лот» видна только с правом auctions.create', async () => {
    vi.mocked(api).mockResolvedValue(page([]));
    const { unmount } = render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);
    await screen.findByText(/Открытых лотов нет/);
    expect(screen.queryByRole('button', { name: 'Создать лот' })).toBeNull();
    unmount();

    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" canCreateLot />);
    expect(await screen.findByRole('button', { name: 'Создать лот' })).toBeDefined();
  });

  it('диалог создаёт лот и обновляет список', async () => {
    let created = false;
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/items/options')
        return [
          {
            id: 'i-1',
            name: 'Клинок рассвета',
            rarity: 'Эпический',
            slot: 'Оружие',
            targetRoles: ['DPS'],
            defaultStartPrice: 120,
            lotsCount: 0,
          },
        ];
      if (path === '/auctions/lot-defaults/i-1')
        return {
          startPrice: 120,
          step: 1,
          markupPct: 50,
          live: {
            durationValue: 1,
            durationUnit: 'MINUTES',
            antiSnipeSec: 30,
            antiSnipeExtendSec: 30,
            noBidTimeoutSec: 120,
          },
          long: {
            durationValue: 2,
            durationUnit: 'DAYS',
            antiSnipeSec: 600,
            antiSnipeExtendSec: 600,
          },
        };
      if (path === '/auctions' && init?.method === 'POST') {
        created = true;
        return { id: 'a-9', status: 'OPEN' };
      }
      if (path.startsWith('/auctions?status=')) return page(created ? [row()] : []);
      throw new Error(`unexpected ${path}`);
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" canCreateLot />);

    fireEvent.click(await screen.findByRole('button', { name: 'Создать лот' }));
    // в открытой модалке две кнопки «Создать лот» — шапка и сабмит формы
    // пикер открывается по фокусу; опцию ждём — до загрузки /items/options её нет
    fireEvent.focus(await screen.findByLabelText('Предмет из справочника'));
    fireEvent.click(await screen.findByRole('option', { name: /Клинок рассвета/ }));
    await waitFor(() =>
      expect((screen.getByLabelText('Стартовая цена') as HTMLInputElement).value).toBe('120'),
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Создать лот' }).pop()!);

    expect(await screen.findByText('Клинок рассвета')).toBeDefined();
  });
});

describe('AuctionLots: перезапуск и отмена из карточки (#386)', () => {
  const RESTARTED = state({ lot: { ...state().lot, firstBidAt: null, endsAt: null }, bids: [] });
  const CANCELLED = state({ lot: { ...state().lot, status: 'CANCELLED' } });
  const live = { state: state(), connection: { status: 'live' as const }, rejoin: vi.fn() };

  let restartBody: Record<string, unknown> | null = null;
  let cancelBody: Record<string, unknown> | null = null;
  let listLoads = 0;
  let restartFailure: { status: number; message: string } | null = null;

  const mockManageApi = () =>
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/auctions?status=')) {
        listLoads += 1;
        return page([row()]);
      }
      if (path === '/auctions/a-1/restart') {
        if (restartFailure)
          throw { status: restartFailure.status, body: { message: restartFailure.message } };
        restartBody = JSON.parse(init!.body as string);
        return { lot: RESTARTED.lot, winner: null, refund: null, repeated: false };
      }
      if (path === '/auctions/a-1/cancel') {
        cancelBody = JSON.parse(init!.body as string);
        return { lot: CANCELLED.lot, winner: null, refund: null, repeated: false };
      }
      throw new Error(`unexpected ${path}`);
    });

  const openCard = async (canDecideLot: boolean) => {
    vi.mocked(useAuctionLot).mockReturnValue(live);
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" canDecideLot={canDecideLot} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
    await screen.findByText('Лот: Клинок рассвета');
  };

  beforeEach(() => {
    restartBody = null;
    cancelBody = null;
    restartFailure = null;
    listLoads = 0;
    live.rejoin = vi.fn();
  });

  it('без права Главы/Админа действий в карточке нет', async () => {
    mockManageApi();
    await openCard(false);
    expect(screen.getByRole('button', { name: 'Сделать ставку' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Начать заново' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Отменить лот' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Завершить досрочно' })).toBeNull();
  });

  it('Глава/Админ видит перезапуск, отмену и досрочное завершение действующего лота', async () => {
    mockManageApi();
    await openCard(true);
    expect(screen.getByRole('button', { name: 'Начать заново' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Отменить лот' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Завершить досрочно' })).toBeDefined();
  });

  it('завершённый и отменённый лот действий не получает', async () => {
    for (const status of ['CLOSED', 'CANCELLED'] as const) {
      vi.mocked(api).mockResolvedValue(page([row({ status })]));
      const { unmount } = render(
        <AuctionLots viewerMemberId="m-1" viewerRole="DPS" canDecideLot />,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
      await screen.findByText('Лот: Клинок рассвета');
      expect(screen.queryByRole('button', { name: 'Начать заново' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Отменить лот' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Завершить досрочно' })).toBeNull();
      unmount();
    }
  });

  it('перезапуск: подтверждение с причиной, история очищена, следующая ставка — от стартовой цены', async () => {
    mockManageApi();
    await openCard(true);
    // до перезапуска: ведущая 150, минимум 155, в истории две ставки
    expect(screen.getByText('Ваша ставка (мин. 155 ДКП)')).toBeDefined();
    expect(screen.getAllByRole('cell', { name: 'Целитель' })).toHaveLength(1);
    const loadsBefore = listLoads;

    fireEvent.click(screen.getByRole('button', { name: 'Начать заново' }));
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Начать лот заново: Клинок рассвета' }),
    );
    expect(dialog.getByText(/Живая раздача снова ждёт первой ставки/)).toBeDefined();
    // без причины запрос не уходит
    fireEvent.click(dialog.getByRole('button', { name: 'Начать заново' }));
    await dialog.findByText('Укажите причину действия');
    expect(restartBody).toBeNull();

    fireEvent.change(dialog.getByLabelText('Причина (попадёт в аудит)'), {
      target: { value: 'договорились переиграть' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Начать заново' }));
    await screen.findByText(
      'Торги начаты заново: ставки прежнего раунда сняты, замороженные очки возвращены.',
    );
    expect(restartBody).toEqual({ comment: 'договорились переиграть' });
    // карточка обновлена сразу: истории нет, ставка — от стартовой цены, таймер ждёт первую ставку
    await waitFor(() => expect(screen.getByText('Ваша ставка (мин. 100 ДКП)')).toBeDefined());
    expect(screen.queryByRole('cell', { name: 'Целитель' })).toBeNull();
    expect(screen.getByText('Ставок пока нет — будете первым.')).toBeDefined();
    expect(screen.getByText(/Таймер стартует с первой ставки/)).toBeDefined();
    // список перечитан и подписка на лот обновлена
    expect(listLoads).toBe(loadsBefore + 1);
    expect(live.rejoin).toHaveBeenCalled();
  });

  it('отмена из карточки: лот становится «Отменён», ставки больше не принимаются', async () => {
    mockManageApi();
    await openCard(true);
    fireEvent.click(screen.getByRole('button', { name: 'Отменить лот' }));
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Отменить лот: Клинок рассвета' }),
    );
    expect(dialog.getByText(/замороженные очки возвращаются игрокам/)).toBeDefined();
    fireEvent.change(dialog.getByLabelText('Причина (попадёт в аудит)'), {
      target: { value: 'остановили торги' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Отменить лот' }));
    await screen.findByText('Лот отменён: заморозки сняты, списаний нет.');
    expect(cancelBody).toEqual({ comment: 'остановили торги' });
    expect(screen.getByText(/Лот отменён: ставки не участвуют в торгах/)).toBeDefined();
    expect(screen.getByText('Отменён')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Сделать ставку' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Начать заново' })).toBeNull();
    expect(live.rejoin).toHaveBeenCalled();
  });

  it('пустая история отменённого лота не зовёт ставить', async () => {
    vi.mocked(useAuctionLot).mockReturnValue({
      ...live,
      state: state({ lot: { ...state().lot, status: 'CANCELLED' }, bids: [] }),
    });
    vi.mocked(api).mockResolvedValue(page([row({ status: 'CANCELLED' })]));
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" canDecideLot />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
    await screen.findByText('Лот: Клинок рассвета');
    expect(await screen.findByText('Ставок не было.')).toBeDefined();
    expect(screen.queryByText('Ставок пока нет — будете первым.')).toBeNull();
  });

  it('отказ сервера: причина остаётся в окне, карточка и список перечитываются', async () => {
    restartFailure = { status: 409, message: 'Начать заново можно только действующий лот' };
    mockManageApi();
    await openCard(true);
    const loadsBefore = listLoads;
    fireEvent.click(screen.getByRole('button', { name: 'Начать заново' }));
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Начать лот заново: Клинок рассвета' }),
    );
    fireEvent.change(dialog.getByLabelText('Причина (попадёт в аудит)'), {
      target: { value: 'причина' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Начать заново' }));
    await dialog.findByText('Начать заново можно только действующий лот');
    expect((dialog.getByLabelText('Причина (попадёт в аудит)') as HTMLInputElement).value).toBe(
      'причина',
    );
    await waitFor(() => expect(listLoads).toBe(loadsBefore + 1));
    expect(live.rejoin).toHaveBeenCalled();
  });
});

describe('AuctionLots: подвкладки состояний (#387)', () => {
  const requested = () => vi.mocked(api).mock.calls.map(([path]) => String(path));

  it('стрелки выбирают соседнее состояние, фокус и список следуют за выбором', async () => {
    vi.mocked(api).mockResolvedValue(page([]));
    render(<AuctionLots viewerMemberId="m-1" viewerRole={null} />);
    const open = await screen.findByRole('tab', { name: 'Открытые' });
    open.focus();

    fireEvent.keyDown(open, { key: 'ArrowRight' });

    const closed = screen.getByRole('tab', { name: 'Завершённые' });
    expect(closed.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(closed);
    expect(await screen.findByText('Завершённых лотов пока нет.')).toBeDefined();
    // каждая вкладка листается на сервере — запрос страницы с первой строки
    expect(requested()).toContain('/auctions?status=CLOSED&limit=20&offset=0');

    fireEvent.keyDown(closed, { key: 'ArrowRight' });
    expect(await screen.findByText('Отменённых лотов пока нет.')).toBeDefined();
    expect(requested()).toContain('/auctions?status=CANCELLED&limit=20&offset=0');
  });

  it('«Создать лот» — отдельная кнопка вне списка подвкладок', async () => {
    vi.mocked(api).mockResolvedValue(page([]));
    render(<AuctionLots viewerMemberId="m-1" viewerRole={null} canCreateLot />);

    const list = await screen.findByRole('tablist', { name: 'Состояния лотов' });
    expect(within(list).getAllByRole('tab')).toHaveLength(3);
    expect(within(list).queryByRole('button', { name: 'Создать лот' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Создать лот' })).toBeDefined();
  });
});

describe('AuctionLots: ожидание выдачи и подтверждение выдачи (#388)', () => {
  /** Торги окончены, победитель определён — предмет ждёт выдачи. */
  const PENDING = row({
    status: 'PENDING_HANDOFF',
    topBid: null,
    myBid: null,
    endsAt: '2026-11-10T18:01:31.000Z',
    winner: AWARDED,
  });
  const DONE = row({
    id: 'a-0',
    itemName: 'Щит стража',
    rarity: null,
    status: 'CLOSED',
    winner: HANDED_OFF,
  });
  const awaiting = state({
    lot: { ...state().lot, status: 'PENDING_HANDOFF', endsAt: '2026-11-10T18:01:31.000Z' },
    winner: AWARDED,
  });
  const live = { connection: { status: 'live' as const }, rejoin: vi.fn() };

  let handedOff: AuctionListRow['winner'] | null;
  let repeated = false;
  let handoffBody: Record<string, unknown> | null = null;
  let handoffFailure: { status: number; message: string } | null = null;
  let listLoads = 0;

  /** Список «Завершённых» и подтверждение: после ответа сервера лот в списке — завершённый. */
  const mockHandoffApi = () =>
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/auctions?status=')) {
        listLoads += 1;
        return page(
          [PENDING, DONE].map((lot) =>
            handedOff && lot.id === PENDING.id
              ? { ...lot, status: 'CLOSED', winner: handedOff }
              : lot,
          ),
        );
      }
      if (path === '/auctions/a-1/handoff') {
        if (handoffFailure)
          throw { status: handoffFailure.status, body: { message: handoffFailure.message } };
        handoffBody = JSON.parse(init!.body as string);
        handedOff = HANDED_OFF;
        return { lot: { ...awaiting.lot, status: 'CLOSED' }, winner: HANDED_OFF, repeated };
      }
      throw new Error(`unexpected ${path}`);
    });

  const pendingCard = () => screen.getByRole('group', { name: 'Лот Клинок рассвета' });
  const openFinished = async (props: Partial<Parameters<typeof AuctionLots>[0]> = {}) => {
    mockHandoffApi();
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" {...props} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Завершённые' }));
    await screen.findByRole('group', { name: 'Лот Клинок рассвета' });
  };
  const openCard = async () => {
    fireEvent.click(within(pendingCard()).getByRole('button', { name: 'Открыть' }));
    const card = within(await screen.findByRole('dialog', { name: 'Лот: Клинок рассвета' }));
    await card.findByText(/Ставки прекращены, предмет ждёт выдачи/);
    return card;
  };

  beforeEach(() => {
    handedOff = null;
    repeated = false;
    handoffBody = null;
    handoffFailure = null;
    listLoads = 0;
    live.rejoin = vi.fn();
  });

  it('в «Завершённых» видны ожидающие и завершённые лоты с разными статусами', async () => {
    await openFinished();
    const pending = pendingCard();
    const done = screen.getByRole('group', { name: 'Лот Щит стража' });

    expect(within(pending).getByText('победитель Целитель')).toBeDefined();
    expect(within(pending).getByText('Ожидает выдачи').className).toContain('text-warning');
    expect(within(done).getByText('получил Целитель')).toBeDefined();
    expect(within(done).getByText('Завершён').className).toContain('text-secondary');
    // завершённый лот приглушён фоном и остаётся доступным: «Открыть» на месте
    expect(done.className).toContain('bg-surface-muted');
    expect(pending.className).not.toContain('bg-surface-muted');
    expect(within(done).getByRole('button', { name: 'Открыть' })).toBeDefined();
    // без права Офицера/Главы/Админа кнопки выдачи нет
    expect(screen.queryByRole('button', { name: 'Отметить выдачу' })).toBeNull();
  });

  it('с правом кнопка «Отметить выдачу» — только у ожидающего лота, рядом с «Открыть»', async () => {
    await openFinished({ canConfirmHandoff: true });
    expect(within(pendingCard()).getAllByRole('button', { name: 'Отметить выдачу' })).toHaveLength(
      1,
    );
    expect(
      within(screen.getByRole('group', { name: 'Лот Щит стража' })).queryByRole('button', {
        name: 'Отметить выдачу',
      }),
    ).toBeNull();
  });

  it('подтверждение из списка: запрос с получателем, список перечитан, лот стал завершённым', async () => {
    await openFinished({ canConfirmHandoff: true });
    const loadsBefore = listLoads;
    fireEvent.click(within(pendingCard()).getByRole('button', { name: 'Отметить выдачу' }));
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Отметить выдачу: Клинок рассвета' }),
    );
    // в окне — получатель и цена; запрос уходит только после подтверждения
    expect(dialog.getByText('Целитель за 225 ДКП')).toBeDefined();
    expect(dialog.getByText(/Ставки и списание не меняются/)).toBeDefined();
    expect(handoffBody).toBeNull();

    fireEvent.click(dialog.getByRole('button', { name: 'Отметить выдачу' }));

    await waitFor(() => expect(handoffBody).toEqual({ winnerId: 'm-2' }));
    // список перечитан после ответа: карточка стала завершённой и приглушённой
    await waitFor(() => expect(pendingCard().className).toContain('bg-surface-muted'));
    expect(listLoads).toBe(loadsBefore + 1);
    expect(screen.queryByRole('dialog')).toBeNull();
    const card = pendingCard();
    expect(within(card).getByText('Завершён')).toBeDefined();
    expect(within(card).getByText('получил Целитель')).toBeDefined();
    // кнопка выдачи исчезла, «Открыть» остался
    expect(within(card).queryByRole('button', { name: 'Отметить выдачу' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Открыть' })).toBeDefined();
  });

  it('отказ сервера (получателя переназначили) остаётся в окне, список перечитывается', async () => {
    handoffFailure = {
      status: 409,
      message: 'Победитель лота изменён — подтвердите выдачу новому получателю',
    };
    await openFinished({ canConfirmHandoff: true });
    const loadsBefore = listLoads;
    fireEvent.click(within(pendingCard()).getByRole('button', { name: 'Отметить выдачу' }));
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Отметить выдачу: Клинок рассвета' }),
    );
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить выдачу' }));

    expect(
      await dialog.findByText('Победитель лота изменён — подтвердите выдачу новому получателю'),
    ).toBeDefined();
    expect(handoffBody).toBeNull();
    // лот мог измениться — список перечитан, окно открыто для повторной попытки
    await waitFor(() => expect(listLoads).toBe(loadsBefore + 1));
    expect(dialog.getByRole('button', { name: 'Отметить выдачу' })).toBeDefined();
  });

  it('в карточке ожидающего лота — итог торгов; без права кнопки выдачи и ставки нет', async () => {
    vi.mocked(useAuctionLot).mockReturnValue({ ...live, state: awaiting });
    await openFinished();
    const card = await openCard();

    expect(card.getByText('Ожидает выдачи').className).toContain('text-warning');
    expect(card.getByText(/Торги окончены: победитель/)).toBeDefined();
    expect(card.queryByRole('button', { name: 'Отметить выдачу' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Сделать ставку' })).toBeNull();
  });

  it('подтверждение из карточки: итог показан, карточка стала завершённой с автором и временем', async () => {
    vi.mocked(useAuctionLot).mockReturnValue({ ...live, state: awaiting });
    await openFinished({ canConfirmHandoff: true });
    const card = await openCard();

    fireEvent.click(card.getByRole('button', { name: 'Отметить выдачу' }));
    const confirm = within(
      await screen.findByRole('dialog', { name: 'Отметить выдачу: Клинок рассвета' }),
    );
    fireEvent.click(confirm.getByRole('button', { name: 'Отметить выдачу' }));

    expect(
      await screen.findByText('Выдача отмечена: предмет получил Целитель за 225 ДКП.'),
    ).toBeDefined();
    expect(handoffBody).toEqual({ winnerId: 'm-2' });
    // карточка после ответа: «Завершён», автор и время выдачи, кнопки выдачи нет
    const updated = within(screen.getByRole('dialog', { name: 'Лот: Клинок рассвета' }));
    expect(updated.getByText('Завершён').className).toContain('text-secondary');
    expect(
      updated.getByText(
        (_, el) =>
          el?.tagName === 'DIV' &&
          /^Предмет получил Целитель за 225 ДКП\. Выдача подтверждена — Глава .+\.$/.test(
            el.textContent ?? '',
          ),
      ),
    ).toBeDefined();
    expect(updated.queryByRole('button', { name: 'Отметить выдачу' })).toBeNull();
    // список перечитан, подписка на срез обновлена
    await waitFor(() => expect(pendingCard().className).toContain('bg-surface-muted'));
    expect(live.rejoin).toHaveBeenCalled();
  });

  it('повторное подтверждение: сервер ответил, что выдача уже была отмечена', async () => {
    repeated = true;
    vi.mocked(useAuctionLot).mockReturnValue({ ...live, state: awaiting });
    await openFinished({ canConfirmHandoff: true });
    const card = await openCard();

    fireEvent.click(card.getByRole('button', { name: 'Отметить выдачу' }));
    const confirm = within(
      await screen.findByRole('dialog', { name: 'Отметить выдачу: Клинок рассвета' }),
    );
    fireEvent.click(confirm.getByRole('button', { name: 'Отметить выдачу' }));

    expect(await screen.findByText('Выдача уже была отмечена — данные не менялись.')).toBeDefined();
    expect(handoffBody).toEqual({ winnerId: 'm-2' });
    expect(
      within(screen.getByRole('dialog', { name: 'Лот: Клинок рассвета' })).getByText('Завершён'),
    ).toBeDefined();
  });

  it('опоздавший ответ прежней вкладки не опустошает список текущей', async () => {
    // первый ответ «Открытых» зависает и приходит последним — как на медленной
    // загрузке страницы в браузерном прогоне
    let resolveOpen: ((value: ReturnType<typeof page>) => void) | undefined;
    const openPromise = new Promise<ReturnType<typeof page>>((resolve) => {
      resolveOpen = resolve;
    });
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/auctions?status=OPEN&limit=20&offset=0') return openPromise;
      if (path === '/auctions?status=CLOSED&limit=20&offset=0')
        return page([
          row({ status: 'PENDING_HANDOFF', topBid: null, myBid: null, winner: AWARDED }),
        ]);
      throw new Error(`unexpected ${path}`);
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);
    await screen.findByText('Загрузка…');

    fireEvent.click(screen.getByRole('tab', { name: 'Завершённые' }));
    expect(await screen.findByRole('group', { name: 'Лот Клинок рассвета' })).toBeDefined();

    // ответ «Открытых» приходит последним — список «Завершённых» остаётся как есть
    await act(async () => {
      resolveOpen!(page([]));
    });
    expect(screen.getByRole('group', { name: 'Лот Клинок рассвета' })).toBeDefined();
    expect(screen.queryByText('Завершённых лотов пока нет.')).toBeNull();
  });
});

describe('AuctionLots: страницы списка и истории ставок (#389)', () => {
  const urls = () => vi.mocked(api).mock.calls.map(([path]) => String(path));
  const listUrls = () => urls().filter((path) => path.startsWith('/auctions?status='));
  const lotsOf = <T,>(count: number, make: (index: number) => T) =>
    Array.from({ length: count }, (_, index) => make(index));
  const offsetOf = (path: string) =>
    Number(new URL(path, 'http://local').searchParams.get('offset'));
  const currentBid = (dialog: ReturnType<typeof within>, amount: number, name: string) =>
    dialog.getByText(
      (_: unknown, el: HTMLElement | null) =>
        el?.textContent === `Текущая ставка: ${amount} ДКП — ${name}` && el.tagName === 'DIV',
    );

  it('вкладка листается на сервере: следующая страница, границы, смена вкладки — с первой', async () => {
    const lots = lotsOf(25, (index) => row({ id: `a-${index}`, itemName: `Меч ${index}` }));
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (!path.startsWith('/auctions?status=OPEN')) return page([]);
      return { entries: lots.slice(offsetOf(path), offsetOf(path) + 20), total: lots.length };
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);

    expect(await screen.findByRole('group', { name: 'Лот Меч 0' })).toBeDefined();
    expect(screen.getAllByRole('group')).toHaveLength(20);
    expect(screen.getByText('1–20 из 25 · Страница 1 из 2')).toBeDefined();
    expect((screen.getByRole('button', { name: 'Назад' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    expect(await screen.findByRole('group', { name: 'Лот Меч 24' })).toBeDefined();
    expect(screen.getAllByRole('group')).toHaveLength(5);
    expect(screen.getByText('21–25 из 25 · Страница 2 из 2')).toBeDefined();
    expect(listUrls().at(-1)).toBe('/auctions?status=OPEN&limit=20&offset=20');
    expect((screen.getByRole('button', { name: 'Далее' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    // после смены страницы фокус и прокрутка возвращаются к началу списка
    expect(document.activeElement).toBe(document.getElementById('auction-lots'));

    fireEvent.click(screen.getByRole('tab', { name: 'Отменённые' }));
    await screen.findByText('Отменённых лотов пока нет.');
    expect(listUrls().at(-1)).toBe('/auctions?status=CANCELLED&limit=20&offset=0');
  });

  it('подтверждение выдачи на последней странице оставляет список на этой странице', async () => {
    const HANDED: AuctionListRow['winner'] = {
      memberId: 'm-2',
      memberName: 'Целитель',
      finalPrice: 225,
      markupPct: 50,
      discountPct: 0,
      handedOffAt: '2026-11-10T19:00:00.000Z',
      handedOffBy: 'Глава',
    };
    const done = (index: number): AuctionListRow => ({
      ...row({
        id: `d-${index}`,
        itemName: `Щит ${index}`,
        status: 'CLOSED',
        topBid: null,
        myBid: null,
      }),
      winner: HANDED,
    });
    const awaiting = row({
      id: 'p-1',
      itemName: 'Клинок',
      status: 'PENDING_HANDOFF',
      topBid: null,
      myBid: null,
      winner: { ...HANDED, handedOffAt: null, handedOffBy: null },
    });
    let handedOff = false;
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith('/auctions?status=')) {
        const rows = [
          ...lotsOf(20, done),
          handedOff ? { ...awaiting, status: 'CLOSED' as const, winner: HANDED } : awaiting,
        ];
        return { entries: rows.slice(offsetOf(path), offsetOf(path) + 20), total: rows.length };
      }
      if (path === '/auctions/p-1/handoff') {
        handedOff = true;
        return {
          lot: { ...state().lot, id: 'p-1', status: 'CLOSED' },
          winner: HANDED,
          repeated: false,
        };
      }
      throw new Error(`unexpected ${path}`);
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" canConfirmHandoff />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Завершённые' }));
    await screen.findByRole('group', { name: 'Лот Щит 0' });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    const card = () => screen.getByRole('group', { name: 'Лот Клинок' });
    await within(await screen.findByRole('group', { name: 'Лот Клинок' })).findByText(
      'победитель Целитель',
    );
    expect(screen.getByText('21–21 из 21 · Страница 2 из 2')).toBeDefined();

    fireEvent.click(within(card()).getByRole('button', { name: 'Отметить выдачу' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Отметить выдачу: Клинок' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить выдачу' }));
    await within(card()).findByText('получил Целитель');
    // та же страница перечитана — на второй странице список и остался
    expect(screen.getByText('21–21 из 21 · Страница 2 из 2')).toBeDefined();
    expect(listUrls().at(-1)).toBe('/auctions?status=CLOSED&limit=20&offset=20');
  });

  it('отмена единственного лота последней страницы открывает существующую страницу', async () => {
    let cancelled = false;
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith('/auctions?status=')) {
        if (!path.startsWith('/auctions?status=OPEN')) return page([]);
        const rows = lotsOf(21, (index) =>
          row({ id: `a-${index}`, itemName: `Меч ${index}` }),
        ).filter((lot) => !cancelled || lot.id !== 'a-20');
        return { entries: rows.slice(offsetOf(path), offsetOf(path) + 20), total: rows.length };
      }
      if (path === '/auctions/a-20/cancel') {
        cancelled = true;
        return {
          lot: { ...state().lot, id: 'a-20', status: 'CANCELLED' },
          winner: null,
          refund: null,
          repeated: false,
        };
      }
      throw new Error(`unexpected ${path}`);
    });
    vi.mocked(useAuctionLot).mockReturnValue({
      state: state({ lot: { ...state().lot, id: 'a-20' } }),
      connection: { status: 'live' },
      rejoin: vi.fn(),
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" canDecideLot />);

    await screen.findByRole('group', { name: 'Лот Меч 0' });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(
      within(await screen.findByRole('group', { name: 'Лот Меч 20' })).getByRole('button', {
        name: 'Открыть',
      }),
    );
    const card = within(await screen.findByRole('dialog', { name: 'Лот: Меч 20' }));
    fireEvent.click(card.getByRole('button', { name: 'Отменить лот' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Отменить лот: Меч 20' }));
    fireEvent.change(dialog.getByLabelText('Причина (попадёт в аудит)'), {
      target: { value: 'торги остановлены' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Отменить лот' }));

    // лот ушёл из вкладки: страница за концом списка заменяется существующей
    await waitFor(() => expect(listUrls().at(-1)).toBe('/auctions?status=OPEN&limit=20&offset=0'));
    await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(20));
    // всё поместилось на одну страницу — навигация скрыта
    expect(screen.queryByRole('navigation', { name: 'Страницы: Лоты' })).toBeNull();
  });

  it('история ставок листается по срезу; лидер и минимум ставки — по всей истории', async () => {
    const bids = lotsOf(23, (index) => ({
      id: `b-${index + 1}`,
      auctionId: 'a-1',
      memberId: `m-${index}`,
      memberName: `Игрок ${index + 1}`,
      amount: 100 + index * 10,
      fullCost: 100 + index * 10,
      markupPct: 0,
      discountPct: 0,
      createdAt: new Date(Date.UTC(2026, 10, 10, 18, 0, index)).toISOString(),
    }));
    vi.mocked(api).mockResolvedValue(page([row()]));
    vi.mocked(useAuctionLot).mockReturnValue({
      state: state({ bids }),
      connection: { status: 'live' },
      rejoin: vi.fn(),
    });
    render(<AuctionLots viewerMemberId="m-1" viewerRole="DPS" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
    const card = within(await screen.findByRole('dialog', { name: 'Лот: Клинок рассвета' }));

    // первая страница — свежие сверху, по 10 ставок
    expect(await card.findByRole('cell', { name: 'Игрок 23' })).toBeDefined();
    expect(card.getAllByRole('row')).toHaveLength(11); // 10 ставок + шапка
    expect(card.queryByRole('cell', { name: 'Игрок 13' })).toBeNull();
    expect(card.getByText('1–10 из 23 · Страница 1 из 3')).toBeDefined();
    // лидер и форма ставки читают полный срез, а не показанную страницу
    expect(currentBid(card, 320, 'Игрок 23')).toBeDefined();
    expect(card.getByText('Ваша ставка (мин. 325 ДКП)')).toBeDefined();

    fireEvent.click(card.getByRole('button', { name: 'Далее' }));
    expect(await card.findByRole('cell', { name: 'Игрок 13' })).toBeDefined();
    expect(card.queryByRole('cell', { name: 'Игрок 23' })).toBeNull();
    expect(card.getByText('11–20 из 23 · Страница 2 из 3')).toBeDefined();

    fireEvent.click(card.getByRole('button', { name: 'Далее' }));
    expect(await card.findByRole('cell', { name: 'Игрок 3' })).toBeDefined();
    expect(card.getByText('21–23 из 23 · Страница 3 из 3')).toBeDefined();
    expect((card.getByRole('button', { name: 'Далее' }) as HTMLButtonElement).disabled).toBe(true);
    // минимум ставки не изменился и на последней странице истории
    expect(card.getByText('Ваша ставка (мин. 325 ДКП)')).toBeDefined();
  });
});
