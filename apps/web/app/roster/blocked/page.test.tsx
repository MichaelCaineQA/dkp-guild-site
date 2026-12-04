import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import BlockedMembersPage from './page';

/** Вкладка «Заблокированные» — UI над /members/blocked; страницы списка (#389). */
vi.mock('../../../lib/api', () => ({ api: vi.fn() }));
vi.mock('../../../components/session-context', () => ({ useSession: vi.fn() }));
const { api } = await import('../../../lib/api');
const { useSession } = await import('../../../components/session-context');

function mockSession(user: Record<string, unknown> | null) {
  vi.mocked(useSession).mockReturnValue({
    user: user as never,
    loading: false,
    reload: vi.fn(),
  });
}

const LEADER = {
  userId: 'u1',
  username: 'leader',
  memberId: 'm-lead',
  rank: 'GUILD_LEADER',
  isAdmin: false,
  blocked: false,
};

const blocked = (index: number) => ({
  id: `b${index}`,
  nickname: `Блок ${String(index).padStart(2, '0')}`,
  rank: 'MEMBER',
  combatRole: null,
  weapons: [],
  discord: null,
  blockedAt: '2026-11-01T10:00:00.000Z',
});

const NAV = 'Страницы: Заблокированные';

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

it('без права управления список недоступен и не запрашивается', async () => {
  mockSession({ ...LEADER, rank: 'OFFICER' });
  render(<BlockedMembersPage />);
  expect(await screen.findByText('Раздел доступен только Главе и Админу.')).toBeDefined();
  expect(api).not.toHaveBeenCalled();
});

it('листается по страницам; разблокировка на последней странице оставляет существующую', async () => {
  mockSession(LEADER);
  let rows = Array.from({ length: 21 }, (_, index) => blocked(index));
  vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/members/blocked') return rows.map((row) => ({ ...row }));
    if (path === '/members/b20/unblock' && init?.method === 'POST') {
      rows = rows.slice(0, 20);
      return { ok: true };
    }
    throw new Error(`unexpected ${path}`);
  });
  render(<BlockedMembersPage />);

  const nav = await screen.findByRole('navigation', { name: NAV });
  expect(nav.textContent).toContain('1–20 из 21 · Страница 1 из 2');
  fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
  const last = await screen.findByRole('row', { name: /Блок 20/ });
  fireEvent.click(within(last).getByRole('button', { name: 'Разблокировать' }));
  fireEvent.change(screen.getByPlaceholderText(/Комментарий/), {
    target: { value: 'Вернулся в гильдию' },
  });
  fireEvent.click(screen.getAllByRole('button', { name: 'Разблокировать' }).at(-1)!);

  // 20 строк уместились на одну страницу — показана она, навигации нет
  expect(await screen.findByText('Блок 00')).toBeDefined();
  expect(screen.queryByText('Блок 20')).toBeNull();
  expect(screen.queryByRole('navigation', { name: NAV })).toBeNull();
  expect(api).toHaveBeenCalledWith('/members/b20/unblock', {
    method: 'POST',
    body: JSON.stringify({ comment: 'Вернулся в гильдию' }),
  });
});

it('ошибка загрузки — сообщение и повтор', async () => {
  mockSession(LEADER);
  let fail = true;
  vi.mocked(api).mockImplementation(async () => {
    if (fail) throw new Error('network');
    return [];
  });
  render(<BlockedMembersPage />);

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Не удалось загрузить заблокированных');

  fail = false;
  fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }));

  expect(await screen.findByText('Заблокированных нет')).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
});
