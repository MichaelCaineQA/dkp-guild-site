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

const ITEMS = [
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
      if (path === '/items') return ITEMS.map((item) => ({ ...item }));
      throw new Error(`unexpected path ${path}`);
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('рядовому показывает справочник без кнопок ведения', async () => {
    mockSession(MEMBER);
    render(<AuctionPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Справочник предметов' }));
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

      fireEvent.click(await screen.findByRole('button', { name: 'Справочник предметов' }));
      expect(await screen.findByRole('button', { name: 'Добавить предмет' })).toBeTruthy();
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
      if (path === '/items') return ITEMS;
      throw new Error(`unexpected path ${path}`);
    });
    render(<AuctionPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Справочник предметов' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Справочник предметов' }));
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
      if (path === '/items') return remaining;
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
      if (path === '/items') return ITEMS;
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

    fireEvent.click(await screen.findByRole('button', { name: 'Справочник предметов' }));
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
    vi.mocked(api).mockResolvedValue([{ ...ITEMS[0], slot: 'Плечи' }]);
    render(<AuctionPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Справочник предметов' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Изменить' }));

    expect(screen.getByRole('combobox', { name: 'Слот' })).toHaveProperty('value', 'Плечи');
  });

  it('помечает предмет «Архибосс» при создании и показывает бейдж в таблице (#208)', async () => {
    mockSession(OFFICER);
    render(<AuctionPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Справочник предметов' }));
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

    fireEvent.click(await screen.findByRole('button', { name: 'Справочник предметов' }));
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
      if (path === '/items') return ITEMS.map((item) => ({ ...item }));
      if (path.startsWith('/auctions?status=')) return [LOT];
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
});
