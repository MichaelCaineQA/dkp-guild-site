import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AbsentMembersPanel } from './absent-members-panel';
import { useSession } from './session-context';
import { api } from '../lib/api';
vi.mock('./session-context', () => ({ useSession: vi.fn() }));
vi.mock('../lib/api', () => ({ api: vi.fn() }));
const row = { id: 'a', memberId: 'm', memberName: 'Игрок', reason: '', seenBy: [] as string[] };
function session(
  rank: 'MEMBER' | 'OFFICER' | 'GUILD_LEADER' | null,
  memberId: string | null = 'head',
  isAdmin = false,
) {
  vi.mocked(useSession).mockReturnValue({
    user: { userId: 'u', username: 'User', rank, memberId, isAdmin, blocked: false },
    loading: false,
    reload: vi.fn(),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValue([row]);
});
afterEach(cleanup);
it('лидер группы видит кнопку для соответствующей заявки', async () => {
  session('MEMBER', 'group-leader');
  vi.mocked(api).mockResolvedValue([{ ...row, canMarkSeen: true }]);
  render(<AbsentMembersPanel eventId="e" eventStartsAt="2027-04-01T00:00:00Z" />);
  expect(await screen.findByRole('button', { name: 'Увидел' })).toBeDefined();
});
it.each(['MEMBER', 'OFFICER'] as const)('%s видит причину, без кнопки Увидел', async (rank) => {
  session(rank);
  render(<AbsentMembersPanel eventId="e" eventStartsAt="2027-04-01T00:00:00Z" />);
  await screen.findByText('Игрок');
  expect(screen.getByText(/Без причины/)).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Увидел' })).toBeNull();
});
it('Глава отмечает и получает ту же seenBy, повторная кнопка недоступна', async () => {
  session('GUILD_LEADER');
  let seen = false;
  vi.mocked(api).mockImplementation(async (_path, options) => {
    if (options?.method === 'POST') {
      seen = true;
      return { ok: true };
    }
    return [{ ...row, seenBy: seen ? ['head'] : [] }];
  });
  render(<AbsentMembersPanel eventId="e" eventStartsAt="2027-04-01T00:00:00Z" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Увидел' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/absences/a/seen', { method: 'POST' }));
  expect(
    ((await screen.findByRole('button', { name: '✓ Увидено' })) as HTMLButtonElement).disabled,
  ).toBe(true);
});
it('резервный админ узнаёт свою отметку без игрового профиля', async () => {
  session(null, null, true);
  vi.mocked(api).mockResolvedValue([{ ...row, seenBy: ['system-admin'] }]);
  render(<AbsentMembersPanel eventId="e" eventStartsAt="2027-04-01T00:00:00Z" />);
  expect(
    ((await screen.findByRole('button', { name: '✓ Увидено' })) as HTMLButtonElement).disabled,
  ).toBe(true);
});
it('ошибка записи остаётся видимой, кнопку можно повторить', async () => {
  session('GUILD_LEADER');
  vi.mocked(api).mockImplementation(async (_p, options) => {
    if (options?.method === 'POST') throw new Error('offline');
    return [row];
  });
  render(<AbsentMembersPanel eventId="e" eventStartsAt="2027-04-01T00:00:00Z" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Увидел' }));
  await screen.findByText(/Не удалось отметить/);
  expect((screen.getByRole('button', { name: 'Увидел' }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

it('отсутствующие листаются; заголовок считает всех, отметка на второй странице остаётся на ней (#389)', async () => {
  session('GUILD_LEADER');
  const many = Array.from({ length: 25 }, (_, index) => ({
    ...row,
    id: `a${index}`,
    memberId: `m${index}`,
    memberName: `Игрок ${String(index).padStart(2, '0')}`,
  }));
  let seen = false;
  vi.mocked(api).mockImplementation(async (_path, options) => {
    if (options?.method === 'POST') {
      seen = true;
      return { ok: true };
    }
    return many.map((entry) => ({ ...entry, seenBy: seen && entry.id === 'a24' ? ['head'] : [] }));
  });
  render(<AbsentMembersPanel eventId="e" eventStartsAt="2027-04-01T00:00:00Z" />);

  expect(await screen.findByText('Игрок 00')).toBeDefined();
  expect(screen.getByText(/Отсутствуют по уважительной \(25\)/)).toBeDefined();
  const nav = screen.getByRole('navigation', { name: 'Страницы: Отсутствующие' });
  expect(nav.textContent).toContain('1–20 из 25 · Страница 1 из 2');
  fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));

  // «Увидел» перечитывает список — показанная страница сохраняется
  const last = (await screen.findByText('Игрок 24')).closest('li')!;
  fireEvent.click(within(last).getByRole('button', { name: 'Увидел' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/absences/a24/seen', { method: 'POST' }));
  expect(
    ((await screen.findByRole('button', { name: '✓ Увидено' })) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(screen.getByText('Игрок 24')).toBeDefined();
  expect(screen.queryByText('Игрок 00')).toBeNull();
  expect(screen.getByText(/Отсутствуют по уважительной \(25\)/)).toBeDefined();
});
