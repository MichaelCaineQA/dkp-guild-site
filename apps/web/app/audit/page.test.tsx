import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AuditPage from './page';
import { api } from '../../lib/api';
import { useSession } from '../../components/session-context';
vi.mock('../../lib/api', () => ({ api: vi.fn() }));
vi.mock('../../components/session-context', () => ({ useSession: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useSession).mockReturnValue({
    user: {
      userId: 'u1',
      username: 'Офицер',
      memberId: 'm1',
      rank: 'OFFICER',
      isAdmin: false,
      blocked: false,
    },
    loading: false,
    reload: vi.fn(),
  });
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/members') return [{ id: 'm1', nickname: 'Глава' }];
    if (path === '/audit/actions') return ['ROLE_CHANGE'];
    return {
      entries: [
        {
          id: 'a1',
          actorMemberId: 'm1',
          actorName: 'Глава',
          action: 'ROLE_CHANGE',
          entityType: 'Member',
          entityId: 'm2',
          comment: 'Назначен офицером',
          createdAt: '2026-11-06T12:00:00Z',
        },
      ],
      total: 100,
    };
  });
});
afterEach(cleanup);

it('рядовой открывает личный журнал', async () => {
  vi.mocked(useSession).mockReturnValue({
    user: {
      userId: 'u2',
      username: 'Игрок',
      memberId: 'm2',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    },
    loading: false,
    reload: vi.fn(),
  });
  render(<AuditPage />);
  expect(await screen.findByText('Комментарий: Назначен офицером')).toBeDefined();
  expect(api).toHaveBeenCalledWith('/audit?limit=50&offset=0');
});

it('показывает журнал, фильтрует и сбрасывает страницу при смене фильтра', async () => {
  render(<AuditPage />);
  expect(await screen.findByText('Комментарий: Назначен офицером')).toBeDefined();
  const nav = screen.getByRole('navigation', { name: 'Страницы: Аудит-лог' });
  expect(nav.textContent).toContain('1–50 из 100 · Страница 1 из 2');
  expect((within(nav).getByRole('button', { name: 'Назад' }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/audit?limit=50&offset=50'));
  // На время загрузки страницы навигация снимается — ищем заново.
  const second = await screen.findByRole('navigation', { name: 'Страницы: Аудит-лог' });
  expect(second.textContent).toContain('51–100 из 100 · Страница 2 из 2');
  expect(
    (within(second).getByRole('button', { name: 'Далее' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText('Кто'), { target: { value: 'm1' } });
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith('/audit?limit=50&offset=0&actorMemberId=m1'),
  );
  // фильтр сменился — открыта первая страница
  await waitFor(() =>
    expect(screen.getByRole('navigation', { name: 'Страницы: Аудит-лог' }).textContent).toContain(
      '1–50 из 100 · Страница 1 из 2',
    ),
  );
  fireEvent.change(screen.getByLabelText('Сущность'), { target: { value: 'Member' } });
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith('/audit?limit=50&offset=0&actorMemberId=m1&entityType=Member'),
  );
});

it('ошибка загрузки перезагружается повтором; неверный период не отправляется (#389)', async () => {
  let failed = true;
  const base = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path.startsWith('/audit?') && failed) throw new Error('offline');
    return base(path, init);
  });
  render(<AuditPage />);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Не удалось загрузить аудит-лог');
  failed = false;
  fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }));
  expect(await screen.findByText('Комментарий: Назначен офицером')).toBeDefined();

  // Конец периода раньше начала: ошибка у фильтров, запроса с этими датами нет.
  const before = vi.mocked(api).mock.calls.length;
  fireEvent.change(screen.getByLabelText('С'), { target: { value: '2026-11-07T12:00' } });
  fireEvent.change(screen.getByLabelText('По'), { target: { value: '2026-11-01T12:00' } });
  const invalidAlert = await screen.findByText('Начало периода должно быть не позже конца');
  expect(invalidAlert.closest('[role="alert"]')).not.toBeNull();
  expect(screen.queryByRole('navigation', { name: 'Страницы: Аудит-лог' })).toBeNull();
  expect(
    vi
      .mocked(api)
      .mock.calls.slice(before)
      .map(([path]) => String(path)),
  ).not.toEqual(expect.arrayContaining([expect.stringMatching(/^\/audit\?.*from=.*to=/)]));
});

it('показывает ошибку загрузки', async () => {
  vi.mocked(api).mockRejectedValue(new Error('offline'));
  render(<AuditPage />);
  expect(await screen.findByRole('alert')).toBeDefined();
});

it('лента без ссылок и счётчика, Система, размеры и совместные даты', async () => {
  render(<AuditPage />);
  const feed = await screen.findByRole('list', { name: 'Записи журнала' });
  expect(feed.querySelectorAll('a')).toHaveLength(0);
  expect(screen.queryByText(/Найдено записей/)).toBeNull();
  fireEvent.change(screen.getByLabelText('Записей на странице'), { target: { value: '10' } });
  await waitFor(() => expect(api).toHaveBeenCalledWith('/audit?limit=10&offset=0'));
  fireEvent.change(screen.getByLabelText('Кто'), { target: { value: '__system__' } });
  fireEvent.change(screen.getByLabelText('Сущность'), { target: { value: 'Event' } });
  fireEvent.change(screen.getByLabelText('С'), { target: { value: '2026-11-01T12:00' } });
  fireEvent.change(screen.getByLabelText('По'), { target: { value: '2026-11-07T12:00' } });
  await waitFor(() => {
    const path = vi
      .mocked(api)
      .mock.calls.filter(([p]) => p.startsWith('/audit?'))
      .at(-1)![0];
    const q = new URL(path, 'http://test').searchParams;
    expect(Object.fromEntries(q)).toEqual({
      limit: '10',
      offset: '0',
      system: 'true',
      entityType: 'Event',
      from: new Date('2026-11-01T12:00').toISOString(),
      to: new Date('2026-11-07T12:00').toISOString(),
    });
  });
  fireEvent.change(screen.getByLabelText('Записей на странице'), { target: { value: '100' } });
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      expect.stringMatching(/^\/audit\?limit=100&offset=0&system=true&entityType=Event/),
    ),
  );
});
it('запись без автора показывает Систему', async () => {
  vi.mocked(api).mockImplementation(async (path) =>
    path === '/members'
      ? []
      : {
          entries: [
            {
              id: 'sys',
              actorName: null,
              entityType: 'Event',
              entityId: 'e',
              action: 'EVENT_STATUS_CHANGE',
              comment: 'Автоматическое завершение',
              createdAt: '2026-11-07T12:00:00Z',
            },
          ],
          total: 1,
        },
  );
  render(<AuditPage />);
  const feed = await screen.findByRole('list', { name: 'Записи журнала' });
  expect(feed.textContent).toContain('Система');
});
