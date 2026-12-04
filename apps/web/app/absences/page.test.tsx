import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AbsencesPage from './page';

/** Мокаем api-клиент и сессию: страница отсутствий — UI над /absences. */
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

const MINE = [
  {
    id: 'a-1',
    memberId: 'm-3',
    memberName: 'ТестРядовой',
    dateFrom: '2026-03-20T00:00:00.000Z',
    dateTo: '2026-03-21T00:00:00.000Z',
    reason: 'Отпуск',
    status: 'ACTIVE',
    seenBy: ['m-off'],
  },
];

const ALL = [
  ...MINE,
  {
    id: 'a-2',
    memberId: 'm-4',
    memberName: 'ТестРядовой2',
    dateFrom: '2026-03-25T00:00:00.000Z',
    dateTo: '2026-03-25T00:00:00.000Z',
    reason: 'Работа',
    status: 'ACTIVE',
    seenBy: [],
  },
];

type Absence = (typeof MINE)[number];

/** Ответ списков /absences (#389): заявки приходят страницей. */
const page = (entries: Absence[]) => ({ entries, total: entries.length });

/** Ряд из count заявок с разными игроками — для страниц списков. */
function rows(idPrefix: string, name: string, count: number, memberId = 'm-4'): Absence[] {
  return Array.from({ length: count }, (_, index) => ({
    ...ALL[1]!,
    id: `${idPrefix}-${index}`,
    memberName: `${name} ${index}`,
    memberId,
  }));
}

const offsetOf = (path: string) => Number(new URL(path, 'http://local').searchParams.get('offset'));

const LEADER = {
  userId: 'u1',
  username: 'test-leader',
  memberId: 'm-off',
  rank: 'GUILD_LEADER',
  isAdmin: false,
  blocked: false,
};

describe('AbsencesPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/absences/candidates') return [];
      if (path.startsWith('/absences/mine?')) return page([...MINE]);
      if (path.startsWith('/absences?')) return page(ALL.map((row) => ({ ...row })));
      throw new Error(`unexpected path ${path}`);
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('рядовый видит форму, свои заявки, но не список гильдии', async () => {
    vi.mocked(api).mockImplementation(async (path: string) =>
      path.startsWith('/absences/mine?') ? page([...MINE]) : page([]),
    );
    mockSession({
      userId: 'u3',
      username: 'test-member',
      memberId: 'm-3',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    });

    render(<AbsencesPage />);

    expect(await screen.findByText('Подать заявку')).toBeDefined();
    expect(await screen.findByText('Отпуск')).toBeDefined();
    expect(screen.getByText('1 видели')).toBeDefined(); // «Увидели» в своей заявке
    expect(screen.getByText('Отменить')).toBeDefined();
    expect(screen.queryByText('Все заявки гильдии')).toBeNull();
    // список группы тоже спрашивает у сервера — страницами
    expect(api).toHaveBeenCalledWith('/absences?limit=20&offset=0');
  });

  it('глава видит и список всех заявок с кнопкой «Увидел» (офицер — нет, решение владельца)', async () => {
    mockSession(LEADER);

    render(<AbsencesPage />);

    expect(await screen.findByText('Все заявки гильдии')).toBeDefined();
    expect(screen.getByText('Работа')).toBeDefined();
    expect(screen.getByText('Увидел')).toBeDefined(); // непросмотренная заявка
    expect(screen.getByText('✓ Увидено')).toBeDefined(); // уже видел
  });

  it('лидер выбирает участника группы при оформлении отсутствия', async () => {
    mockSession({
      userId: 'u',
      username: 'Лидер',
      memberId: 'm-3',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    });
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === '/absences/candidates') return [{ id: 'target', nickname: 'Участник' }];
      if (path === '/absences' && init?.method === 'POST') return { id: 'new' };
      return page([]);
    });
    render(<AbsencesPage />);
    fireEvent.change(await screen.findByLabelText('Игрок'), { target: { value: 'target' } });
    fireEvent.change(screen.getByLabelText('С'), { target: { value: '2026-12-10' } });
    fireEvent.change(screen.getByLabelText('Причина (видна вам и руководству)'), {
      target: { value: 'Работа' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Подать' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        '/absences',
        expect.objectContaining({ body: expect.stringContaining('"memberId":"target"') }),
      ),
    );
  });

  it('непривязанному — подсказка про привязку', async () => {
    mockSession({ userId: 'u4', username: 'stranger', memberId: null, rank: null, isAdmin: false });

    render(<AbsencesPage />);

    expect(await screen.findByText(/заявку на привязку ника/)).toBeDefined();
    expect(api).not.toHaveBeenCalled();
  });
  it('резервный админ читает общий список без запроса чужих заявок как своих', async () => {
    mockSession({
      userId: 'admin:root',
      username: 'Админ',
      memberId: null,
      rank: null,
      isAdmin: true,
      blocked: false,
    });
    render(<AbsencesPage />);
    expect(await screen.findByText('Все заявки гильдии')).toBeDefined();
    expect(api).toHaveBeenCalledWith('/absences?limit=20&offset=0');
    expect(
      vi.mocked(api).mock.calls.some(([path]) => String(path).startsWith('/absences/mine')),
    ).toBe(false);
    expect(screen.queryByRole('button', { name: 'Подать' })).toBeNull();
  });
  it('отправляет точный интервал через полночь в UTC', async () => {
    mockSession({
      userId: 'u',
      username: 'Игрок',
      memberId: 'm-3',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    });
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === '/absences' && init?.method === 'POST') return { id: 'new' };
      if (path === '/absences/candidates') return [];
      return page([]);
    });
    render(<AbsencesPage />);
    fireEvent.change(screen.getByLabelText('Режим'), { target: { value: 'interval' } });
    fireEvent.change(screen.getByLabelText('С'), { target: { value: '2026-12-10' } });
    fireEvent.change(screen.getByLabelText('По (необязательно)'), {
      target: { value: '2026-12-11' },
    });
    fireEvent.change(screen.getByLabelText('Время начала'), { target: { value: '23:30' } });
    fireEvent.change(screen.getByLabelText('Время окончания'), { target: { value: '01:00' } });
    fireEvent.change(screen.getByLabelText('Причина (видна вам и руководству)'), {
      target: { value: 'Работа' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Подать' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        '/absences',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            dateFrom: new Date('2026-12-10T23:30').toISOString(),
            dateTo: new Date('2026-12-11T01:00').toISOString(),
            allDay: false,
            reason: 'Работа',
          }),
        }),
      ),
    );
  });

  describe('страницы списков (#389)', () => {
    const nav = (label: string) => screen.findByRole('navigation', { name: `Страницы: ${label}` });
    const urls = (prefix: string) =>
      vi
        .mocked(api)
        .mock.calls.map(([path]) => String(path))
        .filter((path) => path.startsWith(prefix));

    it('общий список листается на сервере; список на одну страницу — без навигации', async () => {
      const guild = rows('g', 'Игрок', 25);
      mockSession(LEADER);
      vi.mocked(api).mockImplementation(async (path: string) => {
        if (path === '/absences/candidates') return [];
        if (path.startsWith('/absences/mine?')) return page([...MINE]);
        if (path.startsWith('/absences?')) {
          const offset = offsetOf(path);
          return { entries: guild.slice(offset, offset + 20), total: guild.length };
        }
        throw new Error(`unexpected path ${path}`);
      });
      render(<AbsencesPage />);

      const all = await nav('Все заявки гильдии');
      expect(all.textContent).toContain('1–20 из 25 · Страница 1 из 2');
      expect(within(all).getByRole('button', { name: 'Назад' })).toHaveProperty('disabled', true);
      // одна заявка умещается на страницу — навигации у этого списка нет
      expect(screen.queryByRole('navigation', { name: 'Страницы: Мои заявки' })).toBeNull();
      // общий список попросили страницами, а не целиком
      expect(urls('/absences?')).toEqual(['/absences?limit=20&offset=0']);

      fireEvent.click(within(all).getByRole('button', { name: 'Далее' }));

      expect(await screen.findByText('Игрок 24')).toBeDefined();
      expect(screen.queryByText('Игрок 0')).toBeNull();
      expect(urls('/absences?')).toEqual([
        '/absences?limit=20&offset=0',
        '/absences?limit=20&offset=20',
      ]);
      // после смены страницы фокус и прокрутка возвращаются к началу списка
      expect(document.activeElement).toBe(document.getElementById('absences-all'));
      const second = await nav('Все заявки гильдии');
      expect(second.textContent).toContain('21–25 из 25 · Страница 2 из 2');
      expect(within(second).getByRole('button', { name: 'Далее' })).toHaveProperty(
        'disabled',
        true,
      );
      expect(within(second).getByRole('button', { name: 'Назад' })).toHaveProperty(
        'disabled',
        false,
      );
    });

    it('после отмены заявки на последней странице открывается существующая страница', async () => {
      const own = rows('own', 'Своя', 21, 'm-3');
      let gone = false;
      mockSession({ ...LEADER, username: 'test-member', memberId: 'm-3', rank: 'MEMBER' });
      vi.mocked(api).mockImplementation(async (path: string, init) => {
        if (path === '/absences/candidates') return [];
        if (path === '/absences/own-20' && init?.method === 'DELETE') {
          gone = true;
          return { ok: true };
        }
        if (path.startsWith('/absences/mine?')) {
          const list = gone ? own.slice(0, 20) : own;
          const offset = offsetOf(path);
          return { entries: list.slice(offset, offset + 20), total: list.length };
        }
        if (path.startsWith('/absences?')) return page([]);
        throw new Error(`unexpected path ${path}`);
      });
      render(<AbsencesPage />);

      expect(await screen.findByText('Своя 0')).toBeDefined();
      fireEvent.click(within(await nav('Мои заявки')).getByRole('button', { name: 'Далее' }));
      const last = await screen.findByRole('row', { name: /Своя 20/ });
      expect(within(last).getByRole('button', { name: 'Отменить' })).toBeDefined();

      fireEvent.click(within(last).getByRole('button', { name: 'Отменить' }));

      // перечитана та же страница → на ней пусто → открыта предыдущая
      expect(await screen.findByText('Своя 0')).toBeDefined();
      expect(screen.queryByText('Своя 20')).toBeNull();
      expect(screen.getByText('Заявка отменена')).toBeDefined();
      expect(urls('/absences/mine?')).toEqual([
        '/absences/mine?limit=20&offset=0',
        '/absences/mine?limit=20&offset=20',
        '/absences/mine?limit=20&offset=20',
        '/absences/mine?limit=20&offset=0',
      ]);
    });

    it('ошибка загрузки общего списка — сообщение и повтор того же запроса', async () => {
      let fail = true;
      const guild = rows('g', 'Игрок', 25);
      mockSession(LEADER);
      vi.mocked(api).mockImplementation(async (path: string) => {
        if (path === '/absences/candidates') return [];
        if (path.startsWith('/absences/mine?')) return page([...MINE]);
        if (path.startsWith('/absences?')) {
          if (fail) throw new Error('network');
          return { entries: guild.slice(0, 20), total: guild.length };
        }
        throw new Error(`unexpected path ${path}`);
      });
      render(<AbsencesPage />);

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Не удалось загрузить заявки');
      // свои заявки при этом загружены — ошибка одного списка не убирает другой
      expect(await screen.findByText('Отпуск')).toBeDefined();

      fail = false;
      fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }));

      expect(await screen.findByText('Игрок 0')).toBeDefined();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(urls('/absences?')).toEqual([
        '/absences?limit=20&offset=0',
        '/absences?limit=20&offset=0',
      ]);
    });
  });
});
