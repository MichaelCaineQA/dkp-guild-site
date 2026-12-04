import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DkpPage from './page';

vi.mock('../../lib/api', () => ({
  api: vi.fn(),
}));

vi.mock('../../components/session-context', () => ({
  useSession: vi.fn(),
}));

const { api } = await import('../../lib/api');
const { useSession } = await import('../../components/session-context');

function mockSession(user: Record<string, unknown> | null) {
  vi.mocked(useSession).mockReturnValue({
    user: user as never,
    loading: false,
    reload: vi.fn(),
  });
}

const ENTRIES = {
  entries: [
    {
      id: 'd-1',
      memberId: 'm-1',
      memberName: 'Первый',
      type: 'CHECKIN_EARN',
      amount: 5,
      comment: 'Чек-ин старт: код верный',
      eventId: 'e-1',
      createdAt: '2026-03-03T17:00:00.000Z',
    },
    {
      id: 'd-2',
      memberId: 'm-1',
      memberName: 'Первый',
      type: 'ADJUSTMENT',
      amount: -3,
      comment: 'Ошибка прошлого начисления',
      eventId: null,
      createdAt: '2026-03-04T18:00:00.000Z',
    },
  ],
  total: 2,
};

const BALANCES = [
  { memberId: 'm-1', memberName: 'Первый', balance: 2 },
  { memberId: 'm-2', memberName: 'Второй', balance: 0 },
];

const MEMBERS = [
  { id: 'm-1', nickname: 'Первый' },
  { id: 'm-2', nickname: 'Второй' },
];

describe('DkpPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith('/dkp/entries')) {
        return { entries: ENTRIES.entries.map((e) => ({ ...e })), total: ENTRIES.total };
      }
      if (path === '/dkp/balances') {
        return BALANCES.map((b) => ({ ...b }));
      }
      if (path === '/members') {
        return MEMBERS.map((m) => ({ ...m }));
      }
      throw new Error(`unexpected path ${path}`);
    });
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
  });

  it('ссылка из профиля открывает журнал игрока; фильтры остаются в адресе (#389)', async () => {
    mockSession({
      userId: 'u1',
      username: 'test-member',
      memberId: 'm-1',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    });
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path.startsWith('/dkp/entries')) return { entries: ENTRIES.entries, total: 120 };
      if (path === '/dkp/balances') return BALANCES;
      if (path === '/members') return MEMBERS;
      throw new Error(`unexpected path ${path}`);
    });
    window.history.replaceState(null, '', '/dkp?memberId=m-2&type=ADJUSTMENT');
    render(<DkpPage />);

    const nav = await screen.findByRole('navigation', { name: 'Страницы: Операции ДКП' });
    expect(
      vi
        .mocked(api)
        .mock.calls.map(([path]) => String(path))
        .filter((path) => path.startsWith('/dkp/entries')),
    ).toEqual(['/dkp/entries?limit=50&offset=0&memberId=m-2&type=ADJUSTMENT']);
    expect((screen.getByLabelText('Игрок:') as HTMLSelectElement).value).toBe('m-2');
    expect((screen.getByLabelText('Тип:') as HTMLSelectElement).value).toBe('ADJUSTMENT');
    expect(nav.textContent).toContain('1–50 из 120 · Страница 1 из 3');

    // страницы — общей навигацией; «Назад» недоступен на первой
    expect((within(nav).getByRole('button', { name: 'Назад' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        '/dkp/entries?limit=50&offset=50&memberId=m-2&type=ADJUSTMENT',
      ),
    );
    const second = await screen.findByRole('navigation', { name: 'Страницы: Операции ДКП' });
    expect(second.textContent).toContain('Страница 2 из 3');

    // плитка баланса: фильтр по игроку, первая страница и новый адрес
    fireEvent.click(screen.getByRole('button', { name: 'Первый 2' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        '/dkp/entries?limit=50&offset=0&memberId=m-1&type=ADJUSTMENT',
      ),
    );
    expect(window.location.search).toBe('?memberId=m-1&type=ADJUSTMENT');
    await waitFor(() =>
      expect(
        screen.getByRole('navigation', { name: 'Страницы: Операции ДКП' }).textContent,
      ).toContain('Страница 1 из 3'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/dkp/entries?limit=50&offset=0'));
    expect(window.location.search).toBe('');
  });

  it('неизвестный игрок в адресе снимает фильтр; ошибка журнала повторяется (#389)', async () => {
    mockSession({
      userId: 'u1',
      username: 'test-member',
      memberId: 'm-1',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    });
    let fail = true;
    const base = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path: string, init) => {
      if (path.startsWith('/dkp/entries?') && fail) throw new Error('offline');
      return base(path, init);
    });
    window.history.replaceState(null, '', '/dkp?memberId=gone-1');
    render(<DkpPage />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Не удалось загрузить журнал');
    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByText('Чек-ин старт: код верный')).toBeDefined();

    // Игрока нет в составе — журнал показывается целиком, адрес очищен.
    await waitFor(() => expect(window.location.search).toBe(''));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/dkp/entries?limit=50&offset=0'));
    expect((screen.getByLabelText('Игрок:') as HTMLSelectElement).value).toBe('');
  });

  it('рядовый видит балансы гильдии, свой баланс и цепочку операций', async () => {
    mockSession({
      userId: 'u1',
      username: 'test-member',
      memberId: 'm-1',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    });

    render(<DkpPage />);

    expect(await screen.findByText('Чек-ин старт: код верный')).toBeDefined();
    // Текст «Ваш баланс: N ДКП» разбит спанами — ищем по подстроке
    expect(screen.getByText(/Ваш баланс/).textContent).toContain('2');
    expect(screen.getAllByText('Первый').length).toBeGreaterThan(0);
    expect(screen.getAllByText('корректировка').length).toBeGreaterThan(0); // бейдж в таблице + опция фильтра
    expect(screen.getByText('-3')).toBeDefined();
  });

  it('клик по игроку в балансах фильтрует операции', async () => {
    mockSession({
      userId: 'u2',
      username: 'test-member2',
      memberId: 'm-2',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    });

    render(<DkpPage />);
    const players = await screen.findAllByText('Первый');
    fireEvent.click(players[0]!); // плитка балансов
    await waitFor(() => {
      expect(api).toHaveBeenCalledWith(expect.stringContaining('memberId=m-1'));
    });
  });

  it('непривязанному — подсказка про привязку', async () => {
    mockSession({ userId: 'u4', username: 'stranger', memberId: null, rank: null, isAdmin: false });

    render(<DkpPage />);
    expect(await screen.findByText(/заявку на привязку ника/)).toBeDefined();
    expect(api).not.toHaveBeenCalled();
  });

  it('резервный админ без Member видит журнал (issue #183)', async () => {
    mockSession({
      userId: 'admin:root',
      username: 'admin',
      memberId: null,
      rank: null,
      isAdmin: true,
      blocked: false,
    });

    render(<DkpPage />);

    expect(await screen.findByText('Балансы гильдии')).toBeDefined();
    expect(await screen.findByText('Чек-ин старт: код верный')).toBeDefined();
    const call = vi.mocked(api).mock.calls.find((c) => String(c[0]).startsWith('/dkp/entries'));
    expect(call).toBeDefined();
  });
});
