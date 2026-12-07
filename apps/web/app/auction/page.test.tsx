import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuctionPage from './page';

vi.mock('../../lib/api', () => ({
  api: vi.fn(),
}));

vi.mock('../../components/session-context', () => ({
  useSession: vi.fn(),
}));

// Карточка лота подписывается на realtime: в тестах страницы — заглушка без сокета.
vi.mock('../../lib/use-auction-lot', () => ({
  useAuctionLot: vi.fn(),
}));

const { api } = await import('../../lib/api');
const { useSession } = await import('../../components/session-context');
const { useAuctionLot } = await import('../../lib/use-auction-lot');

function mockSession(user: Record<string, unknown> | null) {
  vi.mocked(useSession).mockReturnValue({
    user: user as never,
    loading: false,
    reload: vi.fn(),
  });
}

const MEMBER = { memberId: 'm-1', rank: 'MEMBER', isAdmin: false, blocked: false };
const OFFICER = { memberId: 'm-2', rank: 'OFFICER', isAdmin: false, blocked: false };

type ItemRowLike = {
  id: string;
  name: string;
  rarity: string | null;
  slot: string | null;
  isArchboss: boolean;
  targetRoles: string[];
  defaultStartPrice: number | null;
  lotsCount: number;
};

const ITEMS: ItemRowLike[] = [
  {
    id: 'i-1',
    name: 'Клинок рассвета',
    rarity: 'Эпический 1',
    slot: 'Оружие',
    isArchboss: false,
    targetRoles: ['DPS', 'TANK'],
    defaultStartPrice: 120,
    lotsCount: 2,
  },
  {
    id: 'i-2',
    name: 'Плащ тени',
    rarity: null,
    slot: null,
    isArchboss: false,
    targetRoles: ['ALL'],
    defaultStartPrice: null,
    lotsCount: 0,
  },
  {
    id: 'i-3',
    name: 'Боевой клинок Тевента',
    rarity: 'Эпический 2',
    slot: 'Оружие',
    isArchboss: true,
    targetRoles: ['DPS'],
    defaultStartPrice: 300,
    lotsCount: 0,
  },
];

/** Ответ /items (#389): страницы и поиск по названию — на сервере. */
function itemPage(path: string, rows: readonly ItemRowLike[] = ITEMS) {
  const params = new URL(path, 'http://local').searchParams;
  const needle = (params.get('q') ?? '').toLowerCase();
  const matched = rows.filter((item) => item.name.toLowerCase().includes(needle));
  const offset = Number(params.get('offset'));
  return {
    entries: matched.slice(offset, offset + Number(params.get('limit'))),
    total: matched.length,
  };
}

/** Ответ /auctions?status=… (#389): лоты приходят страницей. */
const lotPage = (entries: unknown[]) => ({ entries, total: entries.length });

describe('AuctionPage (issue #92)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith('/items?')) return itemPage(path);
      throw new Error(`unexpected path ${path}`);
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('рядовому показывает справочник без кнопок ведения', async () => {
    mockSession(MEMBER);
    render(<AuctionPage />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Справочник предметов' }));
    expect(await screen.findByText('Клинок рассвета')).toBeTruthy();
    expect(screen.getByText('ДД, Танк')).toBeTruthy();
    expect(screen.getByText('Все')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Добавить предмет' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Изменить' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Удалить' })).toBeNull();
  });

  it.each(['OFFICER', 'GUILD_LEADER', 'ADMIN'])(
    'рангу %s доступны действия; у предмета с лотами видна причина запрета',
    async (rank) => {
      mockSession({ ...OFFICER, rank });
      render(<AuctionPage />);

      fireEvent.click(await screen.findByRole('tab', { name: 'Справочник предметов' }));
      expect(await screen.findByRole('button', { name: 'Добавить предмет' })).toBeTruthy();
      // строки грузятся асинхронно — ждём их до подсчёта кнопок (гонка на медленном CI, #116)
      await screen.findByText('Клинок рассвета');
      expect(screen.getAllByRole('button', { name: 'Изменить' })).toHaveLength(3);

      const linked = screen.getByRole('row', { name: /Клинок рассвета/ });
      expect(within(linked).getByText('Удаление недоступно из-за связи с лотами')).toBeTruthy();
      expect(within(linked).queryByRole('button', { name: 'Удалить' })).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Удалить' })).toHaveLength(2);
    },
  );

  it('открывает редактирование с текущими полями и сохраняет очищенный слот с причиной', async () => {
    mockSession(OFFICER);
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === '/items/i-3' && init?.method === 'PUT') return {};
      if (path.startsWith('/items?')) return itemPage(path);
      throw new Error(`unexpected path ${path}`);
    });
    render(<AuctionPage />);

    fireEvent.click(screen.getByRole('tab', { name: 'Справочник предметов' }));
    const row = await screen.findByRole('row', { name: /Боевой клинок Тевента/ });
    fireEvent.click(within(row).getByRole('button', { name: 'Изменить' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Изменить предмет' }));
    expect(dialog.getByLabelText('Название')).toHaveProperty('value', 'Боевой клинок Тевента');
    expect(dialog.getByLabelText('Редкость')).toHaveProperty('value', 'Эпический 2');
    expect(dialog.getByLabelText('Слот')).toHaveProperty('value', 'Оружие');
    expect(dialog.getByLabelText('Рекомендованная стартовая цена')).toHaveProperty('value', '300');
    expect(dialog.getByLabelText(/Оружие Архибоссов/)).toHaveProperty('checked', true);
    expect(dialog.getByLabelText('ДД')).toHaveProperty('checked', true);
    fireEvent.change(dialog.getByLabelText('Слот'), { target: { value: '' } });
    fireEvent.change(dialog.getByLabelText('Причина изменения'), {
      target: { value: 'Уточнение слота' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/items/i-3', {
        method: 'PUT',
        body: JSON.stringify({
          name: 'Боевой клинок Тевента',
          rarity: 'Эпический 2',
          slot: null,
          isArchboss: true,
          targetRoles: ['DPS'],
          defaultStartPrice: 300,
          comment: 'Уточнение слота',
        }),
      }),
    );
  });

  async function openRemoveDialog() {
    mockSession(OFFICER);
    render(<AuctionPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'Справочник предметов' }));
    const row = await screen.findByRole('row', { name: /Плащ тени/ });
    fireEvent.click(within(row).getByRole('button', { name: 'Удалить' }));
    return within(screen.getByRole('dialog', { name: 'Удалить предмет?' }));
  }

  it('показывает название предмета и отменяет удаление без запроса', async () => {
    const dialog = await openRemoveDialog();
    expect(dialog.getByText(/«Плащ тени»/)).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Удалить предмет' })).toHaveProperty(
      'disabled',
      true,
    );

    fireEvent.click(dialog.getByRole('button', { name: 'Отмена' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api).not.toHaveBeenCalledWith('/items/i-2', expect.anything());
  });

  it('после подтверждения удаляет предмет из списка', async () => {
    let remaining = ITEMS;
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path.startsWith('/items?')) return itemPage(path, remaining);
      if (path === '/items/i-2' && init?.method === 'DELETE') {
        remaining = ITEMS.filter(({ id }) => id !== 'i-2');
        return { ok: true };
      }
      throw new Error(`unexpected path ${path}`);
    });
    const dialog = await openRemoveDialog();
    fireEvent.change(dialog.getByLabelText('Причина удаления'), { target: { value: 'Дубликат' } });

    fireEvent.click(dialog.getByRole('button', { name: 'Удалить предмет' }));

    await waitFor(() => expect(screen.queryByText('Плащ тени')).toBeNull());
    expect(api).toHaveBeenCalledWith('/items/i-2', {
      method: 'DELETE',
      body: JSON.stringify({ comment: 'Дубликат' }),
    });
  });

  it('показывает серверный конфликт в диалоге удаления', async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (path.startsWith('/items?')) return itemPage(path);
      throw { body: { message: 'Предмет связан с лотом' } };
    });
    const dialog = await openRemoveDialog();
    fireEvent.change(dialog.getByLabelText('Причина удаления'), { target: { value: 'Дубликат' } });

    fireEvent.click(dialog.getByRole('button', { name: 'Удалить предмет' }));

    expect(await dialog.findByRole('alert')).toHaveProperty(
      'textContent',
      'Предмет связан с лотом',
    );
  });

  it('создаёт предмет через форму и перечитывает список', async () => {
    mockSession(OFFICER);
    render(<AuctionPage />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Справочник предметов' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить предмет' }));

    const nameInput = document.querySelector('dialog input')!;
    fireEvent.change(nameInput, { target: { value: 'Посох бури' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => {
      expect(api).toHaveBeenCalledWith(
        '/items',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            name: 'Посох бури',
            rarity: null,
            slot: null,
            isArchboss: false,
            targetRoles: ['ALL'],
            defaultStartPrice: null,
          }),
        }),
      );
    });
  });

  it('показывает старый слот при редактировании записанного предмета', async () => {
    mockSession(OFFICER);
    vi.mocked(api).mockResolvedValue(
      itemPage('/items?limit=50&offset=0', [{ ...ITEMS[0], slot: 'Плечи' }]),
    );
    render(<AuctionPage />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Справочник предметов' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Изменить' }));

    expect(screen.getByRole('combobox', { name: 'Слот' })).toHaveProperty('value', 'Плечи');
  });

  it('помечает предмет «Архибосс» при создании и показывает бейдж в таблице (#208)', async () => {
    mockSession(OFFICER);
    render(<AuctionPage />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Справочник предметов' }));
    // Уже отмеченный предмет виден бейджем в таблице.
    expect(await screen.findAllByText('Архибосс')).not.toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Добавить предмет' }));
    const nameInput = document.querySelector('dialog input')!;
    fireEvent.change(nameInput, { target: { value: 'Зачарованный клинок Белландир' } });
    fireEvent.click(screen.getByLabelText(/Оружие Архибоссов/));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => {
      expect(api).toHaveBeenCalledWith(
        '/items',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            name: 'Зачарованный клинок Белландир',
            rarity: null,
            slot: null,
            isArchboss: true,
            targetRoles: ['ALL'],
            defaultStartPrice: null,
          }),
        }),
      );
    });
  });

  it('требует хотя бы одну целевую роль в форме', async () => {
    mockSession(OFFICER);
    render(<AuctionPage />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Справочник предметов' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить предмет' }));
    fireEvent.click(screen.getByLabelText('Все'));

    expect(screen.getByText('Выберите, кому нужен предмет')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('право Главы/Админа на перезапуск и отмену доходит до карточки лота, остальным действий нет (#386)', async () => {
    const LOT = {
      id: 'a-1',
      status: 'OPEN',
      itemName: 'Клинок рассвета',
      rarity: null,
      targetRoles: ['ALL'],
      startPrice: 1,
      step: 1,
      markupPct: 0,
      discountPct: 0,
      myPreferred: false,
      timerKind: 'OPENING',
      antiSnipeSec: 0,
      antiSnipeExtendSec: 0,
      noBidTimeoutSec: null,
      firstBidAt: null,
      endsAt: '2027-01-01T00:00:00.000Z',
      createdAt: '2026-12-03T12:00:00.000Z',
      topBid: null,
      myBid: null,
      winner: null,
    };
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith('/items?')) return itemPage(path);
      if (path.startsWith('/auctions?status=')) return lotPage([LOT]);
      if (path.startsWith('/profiles/')) return { combatRole: null };
      throw new Error(`unexpected path ${path}`);
    });
    vi.mocked(useAuctionLot).mockReturnValue({
      state: null,
      connection: { status: 'connecting' },
      rejoin: vi.fn(),
    });
    const session = {
      userId: 'u-1',
      username: 'player',
      memberId: 'm-1',
      isAdmin: false,
      blocked: false,
    };

    const expectActions = (allowed: boolean) => {
      const restart = screen.queryByRole('button', { name: 'Начать заново' });
      const cancel = screen.queryByRole('button', { name: 'Отменить лот' });
      expect(restart !== null).toBe(allowed);
      expect(cancel !== null).toBe(allowed);
    };

    for (const [rank, allowed] of [
      ['GUILD_LEADER', true],
      ['OFFICER', false],
      ['MEMBER', false],
    ] as const) {
      mockSession({ ...session, rank });
      const { unmount } = render(<AuctionPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
      await screen.findByText('Лот: Клинок рассвета');
      expectActions(allowed);
      unmount();
    }
  });

  it('право отмечать выдачу (Глава/Админ/Офицер) доходит до списка лотов (#388)', async () => {
    const LOT = {
      id: 'a-1',
      status: 'PENDING_HANDOFF',
      itemName: 'Клинок рассвета',
      rarity: null,
      targetRoles: ['ALL'],
      startPrice: 1,
      step: 1,
      markupPct: 0,
      discountPct: 0,
      myPreferred: false,
      timerKind: 'OPENING',
      antiSnipeSec: 0,
      antiSnipeExtendSec: 0,
      noBidTimeoutSec: null,
      firstBidAt: '2027-01-01T00:00:00.000Z',
      endsAt: '2027-01-01T00:10:00.000Z',
      createdAt: '2026-12-03T12:00:00.000Z',
      topBid: null,
      myBid: null,
      winner: {
        memberId: 'm-2',
        memberName: 'Игрок Два',
        finalPrice: 150,
        markupPct: 0,
        discountPct: 0,
        handedOffAt: null,
        handedOffBy: null,
      },
    };
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith('/items?')) return itemPage(path);
      if (path.startsWith('/auctions?status=')) return lotPage([LOT]);
      if (path.startsWith('/profiles/')) return { combatRole: null };
      throw new Error(`unexpected path ${path}`);
    });
    vi.mocked(useAuctionLot).mockReturnValue({
      state: null,
      connection: { status: 'connecting' },
      rejoin: vi.fn(),
    });
    const session = {
      userId: 'u-1',
      username: 'player',
      memberId: 'm-1',
      isAdmin: false,
      blocked: false,
    };

    for (const [user, allowed] of [
      [{ ...session, rank: 'GUILD_LEADER' }, true],
      [{ ...session, rank: 'OFFICER' }, true],
      // резервный Админ — право по флагу, а не по рангу
      [{ ...session, rank: 'MEMBER', isAdmin: true }, true],
      [{ ...session, rank: 'MEMBER' }, false],
    ] as const) {
      mockSession(user);
      const { unmount } = render(<AuctionPage />);
      await screen.findByRole('button', { name: 'Открыть' });
      expect(screen.queryByRole('button', { name: 'Отметить выдачу' }) !== null).toBe(allowed);
      unmount();
    }
  });
});

describe('AuctionPage: вкладки двух уровней (#387)', () => {
  const PROFILE_MEMBER = { id: 'm-9', nickname: 'Игрок из профиля' };

  /** Ответы API по путям: лоты пусты, в лут-логе одна запись выборки фильтров. */
  function mockAuctionApi() {
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith('/items?')) return itemPage(path);
      if (path.startsWith('/auctions?status=')) return lotPage([]);
      if (path === '/items/options') return ITEMS;
      if (path === '/members') return [PROFILE_MEMBER];
      if (path === '/events') return [];
      if (path.startsWith('/auctions/loot-log?')) return { entries: [], total: 0 };
      if (path.startsWith('/profiles/')) return { combatRole: null };
      throw new Error(`unexpected path ${path}`);
    });
  }
  const requested = () => vi.mocked(api).mock.calls.map(([path]) => String(path));
  const lootLogLoads = () => requested().filter((path) => path.startsWith('/auctions/loot-log?'));

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuctionApi();
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
  });

  it('«Лоты / Лут-лог / Справочник предметов» — один список вкладок, каждой отвечает свой список', async () => {
    mockSession(MEMBER);
    render(<AuctionPage />);

    const list = screen.getByRole('tablist', { name: 'Разделы аукциона' });
    expect(
      within(list)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Лоты', 'Лут-лог', 'Справочник предметов']);
    expect(await screen.findByText(/Открытых лотов нет/)).toBeDefined();
    expect(requested()).toContain('/auctions?status=OPEN&limit=20&offset=0');
    expect(lootLogLoads()).toHaveLength(0);

    fireEvent.click(within(list).getByRole('tab', { name: 'Лут-лог' }));
    expect(await screen.findByText(/Кто что взял и за сколько/)).toBeDefined();
    expect(screen.queryByText(/Открытых лотов нет/)).toBeNull();
    expect(await waitFor(() => lootLogLoads())).toHaveLength(1);

    fireEvent.click(within(list).getByRole('tab', { name: 'Справочник предметов' }));
    expect(await screen.findByText('Клинок рассвета')).toBeDefined();
    expect(screen.queryByText(/Кто что взял и за сколько/)).toBeNull();

    fireEvent.click(within(list).getByRole('tab', { name: 'Лоты' }));
    expect(await screen.findByText(/Открытых лотов нет/)).toBeDefined();
    expect(screen.queryByText('Клинок рассвета')).toBeNull();
  });

  it('стрелка выбирает соседнюю вкладку, переводит фокус и открывает её панель', async () => {
    mockSession(MEMBER);
    render(<AuctionPage />);
    const lots = await screen.findByRole('tab', { name: 'Лоты' });
    lots.focus();

    fireEvent.keyDown(lots, { key: 'ArrowRight' });

    const log = screen.getByRole('tab', { name: 'Лут-лог' });
    expect(log.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(log);
    expect(await screen.findByText(/Кто что взял и за сколько/)).toBeDefined();
  });

  it('внутри «Лотов» состояния лотов — свой список вкладок; «Создать лот» — отдельная кнопка', async () => {
    mockSession({ ...MEMBER, rank: 'GUILD_LEADER' });
    render(<AuctionPage />);
    expect(await screen.findByText(/Открытых лотов нет/)).toBeDefined();

    const sections = screen.getByRole('tablist', { name: 'Разделы аукциона' });
    const statuses = screen.getByRole('tablist', { name: 'Состояния лотов' });
    expect(sections.contains(statuses)).toBe(false);
    expect(
      within(statuses)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Открытые', 'Завершённые', 'Отменённые']);
    // создание лота — действие, а не пункт навигации
    for (const list of [sections, statuses]) {
      expect(within(list).getAllByRole('tab')).toHaveLength(3);
      expect(within(list).queryByRole('button', { name: 'Создать лот' })).toBeNull();
    }
    expect(screen.getByRole('button', { name: 'Создать лот' })).toBeDefined();

    fireEvent.click(within(statuses).getByRole('tab', { name: 'Отменённые' }));
    expect(await screen.findByText('Отменённых лотов пока нет.')).toBeDefined();
    expect(requested()).toContain('/auctions?status=CANCELLED&limit=20&offset=0');
    // верхний уровень при этом не изменился
    expect(within(sections).getByRole('tab', { name: 'Лоты' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.getByRole('button', { name: 'Создать лот' })).toBeDefined();
  });

  it('переход из профиля по ?loot-member открывает лут-лог с фильтром и хранит его при возврате на вкладку', async () => {
    window.history.replaceState(null, '', '/auction?loot-member=m-9');
    mockSession(MEMBER);
    render(<AuctionPage />);

    const log = await screen.findByRole('tab', { name: 'Лут-лог' });
    await waitFor(() => expect(log.getAttribute('aria-selected')).toBe('true'));
    expect(await screen.findByRole('option', { name: 'Игрок из профиля' })).toBeDefined();
    expect(screen.getByRole('combobox', { name: 'Фильтр по игроку' })).toHaveProperty(
      'value',
      'm-9',
    );
    await waitFor(() => expect(lootLogLoads()).toHaveLength(1));
    expect(lootLogLoads()[0]).toContain('memberId=m-9');

    // ушёл на лоты и вернулся — фильтр из ссылки сохранён
    fireEvent.click(screen.getByRole('tab', { name: 'Лоты' }));
    expect(await screen.findByText(/Открытых лотов нет/)).toBeDefined();
    fireEvent.click(screen.getByRole('tab', { name: 'Лут-лог' }));
    await waitFor(() => expect(lootLogLoads()).toHaveLength(2));
    expect(lootLogLoads()[1]).toContain('memberId=m-9');
    expect(await screen.findByRole('combobox', { name: 'Фильтр по игроку' })).toHaveProperty(
      'value',
      'm-9',
    );
  });
});

describe('AuctionPage: страницы и поиск справочника (#389)', () => {
  const FOURTH: ItemRowLike = {
    id: 'i-4',
    name: 'Щит зари',
    rarity: null,
    slot: 'Щит',
    isArchboss: false,
    targetRoles: ['TANK'],
    defaultStartPrice: null,
    lotsCount: 0,
  };

  /**
   * Ответ /items: на сервере 60 записей при лимите 50 — вторая страница с одним
   * предметом. `gone` — предмет второй страницы удалён, осталась одна страница.
   */
  function catalog(path: string, gone = false) {
    const params = new URL(path, 'http://local').searchParams;
    const needle = (params.get('q') ?? '').toLowerCase();
    const rows = Number(params.get('offset')) === 0 ? ITEMS : gone ? [] : [FOURTH];
    const matched = rows.filter((item) => item.name.toLowerCase().includes(needle));
    return { entries: matched, total: gone ? 50 : needle ? matched.length : 60 };
  }

  function mockCatalog() {
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith('/items?')) return catalog(path);
      if (path.startsWith('/auctions?status=')) return lotPage([]);
      if (path.startsWith('/profiles/')) return { combatRole: null };
      throw new Error(`unexpected path ${path}`);
    });
  }

  /** Адреса GET-запросов справочника в порядке отправки. */
  const catalogUrls = () =>
    vi
      .mocked(api)
      .mock.calls.filter(([path, init]) => String(path).startsWith('/items?') && !init)
      .map(([path]) => String(path));
  const nav = () => screen.getByRole('navigation', { name: 'Страницы: Предметы справочника' });
  const move = (name: 'Назад' | 'Далее') => within(nav()).getByRole('button', { name });

  beforeEach(() => {
    vi.clearAllMocks();
    mockCatalog();
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
  });

  it('страницы запрашивает сервер, кнопки недоступны на границах, поиск открывает первую страницу с q', async () => {
    mockSession(MEMBER);
    render(<AuctionPage />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Справочник предметов' }));

    expect(await screen.findByText('Клинок рассвета')).toBeTruthy();
    expect(catalogUrls()).toEqual(['/items?limit=50&offset=0']);
    expect(nav().textContent).toContain('1–50 из 60 · Страница 1 из 2');
    expect(move('Назад')).toHaveProperty('disabled', true);

    fireEvent.click(move('Далее'));

    expect(await screen.findByText('Щит зари')).toBeTruthy();
    expect(screen.queryByText('Клинок рассвета')).toBeNull();
    expect(catalogUrls()).toEqual(['/items?limit=50&offset=0', '/items?limit=50&offset=50']);
    expect(nav().textContent).toContain('51–60 из 60 · Страница 2 из 2');
    expect(move('Далее')).toHaveProperty('disabled', true);
    expect(move('Назад')).toHaveProperty('disabled', false);

    // поиск уходит на сервер с параметром q и открывает первую страницу
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск по названию' }), {
      target: { value: 'клинок' },
    });
    expect(await screen.findByText('Клинок рассвета')).toBeTruthy();
    expect(screen.queryByText('Плащ тени')).toBeNull();
    expect(Object.fromEntries(new URL(catalogUrls()[2]!, 'http://local').searchParams)).toEqual({
      limit: '50',
      offset: '0',
      q: 'клинок',
    });
    // результаты поиска уместились на одну страницу — навигации нет
    expect(screen.queryByRole('navigation', { name: 'Страницы: Предметы справочника' })).toBeNull();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск по названию' }), {
      target: { value: 'несуществующий' },
    });
    expect(await screen.findByText('Ничего не найдено')).toBeTruthy();
  });

  it('ошибка загрузки — сообщение и повтор того же запроса', async () => {
    mockSession(MEMBER);
    let fail = true;
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith('/items?')) {
        if (fail) throw new Error('network');
        return catalog(path);
      }
      if (path.startsWith('/auctions?status=')) return lotPage([]);
      if (path.startsWith('/profiles/')) return { combatRole: null };
      throw new Error(`unexpected path ${path}`);
    });
    render(<AuctionPage />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Справочник предметов' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Не удалось загрузить справочник предметов');
    expect(screen.queryByText('Загрузка…')).toBeNull();

    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }));

    expect(await screen.findByText('Клинок рассвета')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(catalogUrls()).toEqual(['/items?limit=50&offset=0', '/items?limit=50&offset=0']);
  });

  it('после удаления единственного предмета второй страницы открывается существующая страница', async () => {
    mockSession(OFFICER);
    let gone = false;
    vi.mocked(api).mockImplementation(async (path: string, init) => {
      if (path.startsWith('/items?')) return catalog(path, gone);
      if (path === '/items/i-4' && init?.method === 'DELETE') {
        gone = true;
        return { ok: true };
      }
      if (path.startsWith('/auctions?status=')) return lotPage([]);
      if (path.startsWith('/profiles/')) return { combatRole: null };
      throw new Error(`unexpected path ${path}`);
    });
    render(<AuctionPage />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Справочник предметов' }));

    expect(await screen.findByText('Клинок рассвета')).toBeTruthy();
    fireEvent.click(move('Далее'));
    const row = await screen.findByRole('row', { name: /Щит зари/ });
    fireEvent.click(within(row).getByRole('button', { name: 'Удалить' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Удалить предмет?' }));
    fireEvent.change(dialog.getByLabelText('Причина удаления'), { target: { value: 'Дубликат' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Удалить предмет' }));

    // перечитана та же страница → на ней пусто → открыта предыдущая
    expect(await screen.findByText('Клинок рассвета')).toBeTruthy();
    expect(screen.queryByText('Щит зари')).toBeNull();
    expect(catalogUrls().slice(1)).toEqual([
      '/items?limit=50&offset=50',
      '/items?limit=50&offset=50',
      '/items?limit=50&offset=0',
    ]);
    expect(api).toHaveBeenCalledWith('/items/i-4', {
      method: 'DELETE',
      body: JSON.stringify({ comment: 'Дубликат' }),
    });
  });
});
