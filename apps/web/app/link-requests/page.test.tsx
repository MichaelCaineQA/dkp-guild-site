import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LinkRequestsPage from './page';

vi.mock('../../lib/api', () => ({ api: vi.fn() }));
vi.mock('../../components/session-context', () => ({ useSession: vi.fn() }));
const { api } = await import('../../lib/api');
const { useSession } = await import('../../components/session-context');

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api).mockResolvedValue([]);
});
afterEach(cleanup);
const session = (rank: 'MEMBER' | 'OFFICER' | 'GUILD_LEADER' | null, isAdmin = false) => {
  vi.mocked(useSession).mockReturnValue({
    user: {
      userId: 'u1',
      username: 'Тест',
      memberId: isAdmin ? null : 'm1',
      rank,
      isAdmin,
      blocked: false,
    },
    loading: false,
    reload: vi.fn(),
  });
};
it.each(['MEMBER', 'OFFICER'] as const)(
  '%s не запрашивает очередь и не видит управление',
  async (rank) => {
    session(rank);
    render(<LinkRequestsPage />);
    expect(await screen.findByText('Раздел доступен Главе и Админу.')).toBeDefined();
    expect(api).not.toHaveBeenCalled();
    expect(screen.queryByText('Принять в гильдию')).toBeNull();
  },
);
it.each([false, true])('Глава/резервный Админ загружает очередь, isAdmin=%s', async (isAdmin) => {
  session(isAdmin ? null : 'GUILD_LEADER', isAdmin);
  render(<LinkRequestsPage />);
  expect(await screen.findByText('Новых заявок нет')).toBeDefined();
  expect(api).toHaveBeenCalledWith('/auth/link-requests');
});
it.each([false, true])(
  'Глава/резервный Админ видит вкладку «Заблокированные» на заявках, isAdmin=%s (issue #183)',
  async (isAdmin) => {
    session(isAdmin ? null : 'GUILD_LEADER', isAdmin);
    render(<LinkRequestsPage />);
    expect(await screen.findByText('Новых заявок нет')).toBeDefined();
    const tabs = screen.getByRole('navigation', { name: 'Вкладки состава' });
    expect(tabs.textContent).toContain('Заявки');
    expect(tabs.textContent).toContain('Заблокированные');
  },
);

const request = (index: number) => ({
  id: `r${index}`,
  nickname: `Заявка ${String(index).padStart(2, '0')}`,
  createdAt: '2026-12-01T10:00:00.000Z',
  gearScore: null,
  screenshotIds: [],
  combatRole: null,
  weapons: [],
  user: { username: `user${index}` },
});
const navName = 'Страницы: Заявки на вступление';

it('очередь листается по страницам; принятие заявки на последней странице оставляет существующую (#389)', async () => {
  session('GUILD_LEADER');
  let queue = Array.from({ length: 21 }, (_, index) => request(index));
  vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/auth/link-requests') return queue.map((row) => ({ ...row }));
    if (path === '/auth/link-requests/r20/approve' && init?.method === 'POST') {
      queue = queue.slice(0, 20);
      return { ok: true };
    }
    throw new Error(`unexpected ${path}`);
  });
  render(<LinkRequestsPage />);

  const nav = await screen.findByRole('navigation', { name: navName });
  expect(nav.textContent).toContain('1–20 из 21 · Страница 1 из 2');
  fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
  const last = await screen.findByRole('row', { name: /Заявка 20/ });
  expect(within(last).getByRole('button', { name: 'Принять в гильдию' })).toBeDefined();

  fireEvent.click(within(last).getByRole('button', { name: 'Принять в гильдию' }));

  // 20 заявок уместились на одну страницу — показана она, навигации нет
  expect(await screen.findByText('Заявка 00')).toBeDefined();
  expect(screen.queryByText('Заявка 20')).toBeNull();
  expect(screen.queryByRole('navigation', { name: navName })).toBeNull();
});

it('ошибка загрузки очереди — сообщение и повтор', async () => {
  session('GUILD_LEADER');
  let fail = true;
  vi.mocked(api).mockImplementation(async () => {
    if (fail) throw new Error('network');
    return [];
  });
  render(<LinkRequestsPage />);

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Не удалось загрузить заявки');

  fail = false;
  fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }));

  expect(await screen.findByText('Новых заявок нет')).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
});
