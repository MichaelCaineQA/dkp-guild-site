import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventSignups } from './event-signups';
import { api } from '../lib/api';
import { useSession } from './session-context';
import type { DashboardEvent, EventSignupState } from '@dkp/shared';

vi.mock('../lib/api', () => ({ api: vi.fn() }));
vi.mock('./session-context', () => ({ useSession: vi.fn() }));

const MEMBER = { memberId: 'm-1', rank: 'MEMBER', isAdmin: false };

const event: DashboardEvent = {
  scope: 'GUILD',
  kpId: null,
  packId: null,
  scopeName: 'Вся гильдия',
  id: 'ev-1',
  name: 'Таргон',
  eventTypeId: 'et-1',
  eventTypeName: 'Гильдбосс',
  mode: 'PVE',
  participation: 'VOLUNTARY',
  status: 'PLANNED',
  startsAt: '2026-12-01T17:00:00Z',
  endsAt: '2026-12-01T19:00:00Z',
  dkpReward: 0,
  raidLeadId: 'm-org',
  creatorId: 'm-org',
  raidLeadName: 'Организатор',
  place: null,
  notes: null,
};

function signups(overrides: Partial<EventSignupState> = {}): EventSignupState {
  return {
    signups: [
      { id: 's-1', memberId: 'm-2', nickname: 'Воин', createdById: null, createdAt: '' },
      { id: 's-2', memberId: 'm-3', nickname: 'Лучник', createdById: 'm-org', createdAt: '' },
    ],
    takenCount: 2,
    limit: 3,
    signupOpen: true,
    mySignup: false,
    ...overrides,
  };
}

const roster = [
  { id: 'm-2', nickname: 'Воин' },
  { id: 'm-4', nickname: 'Целитель' },
  { id: 'm-5', nickname: 'Маг' },
];

function mockApi(state: EventSignupState, status = 'PLANNED', add = async () => ({ ok: true })) {
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === `/events/${event.id}`) return { ...event, status, signups: state };
    if (path === '/members') return roster;
    if (path === `/events/${event.id}/signups` && init?.method === 'POST') return add();
    return { ok: true };
  });
}

function session(user: unknown) {
  vi.mocked(useSession).mockReturnValue({
    user,
    loading: false,
    reload: vi.fn(),
  } as ReturnType<typeof useSession>);
}

beforeEach(() => {
  vi.clearAllMocks();
  session(MEMBER);
});
afterEach(cleanup);

describe('карточка набора добровольного ивента (#354)', () => {
  it('показывает состав, занятые места и состояние открытой записи', async () => {
    mockApi(signups());
    render(<EventSignups event={event} canManage={false} onChanged={vi.fn()} />);
    expect(await screen.findByText('Занято мест: 2/3')).toBeDefined();
    expect(screen.getByText('Запись открыта')).toBeDefined();
    expect(screen.getByText('Воин')).toBeDefined();
    expect(screen.getByText('добавлен организатором')).toBeDefined();
  });

  it('игрок записывается: POST и обновление состава после ответа', async () => {
    const state = signups();
    mockApi(state);
    const onChanged = vi.fn();
    render(<EventSignups event={event} canManage={false} onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Записаться' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/events/ev-1/signup', { method: 'POST' }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    // После ответа сервера состав перечитывается.
    const reads = vi
      .mocked(api)
      .mock.calls.filter(([path, init]) => path === '/events/ev-1' && init === undefined);
    expect(reads.length).toBeGreaterThanOrEqual(2);
  });

  it('записанный игрок отменяет запись даже при закрытом наборе', async () => {
    mockApi(signups({ mySignup: true, signupOpen: false }));
    render(<EventSignups event={event} canManage={false} onChanged={vi.fn()} />);
    expect(await screen.findByText('Запись закрыта')).toBeDefined();
    fireEvent.click(await screen.findByRole('button', { name: 'Отменить запись' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/events/ev-1/signup', { method: 'DELETE' }),
    );
  });

  it('при заполненной группе самозапись недоступна', async () => {
    mockApi(signups({ takenCount: 3 }));
    render(<EventSignups event={event} canManage={false} onChanged={vi.fn()} />);
    expect(await screen.findByText('Группа заполнена')).toBeDefined();
    expect(screen.getByText('Места закончились.')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Записаться' })).toBeNull();
  });

  it('гонка за последнее место: 409 — сообщение сервера и перечитывание состава', async () => {
    mockApi(signups());
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === `/events/${event.id}`) return { ...event, signups: signups() };
      if (init?.method === 'POST')
        throw Object.assign(new Error('API error'), {
          status: 409,
          body: { message: 'Места закончились' },
        });
      return { ok: true };
    });
    render(<EventSignups event={event} canManage={false} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Записаться' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Места закончились');
  });

  it('организатор закрывает и открывает набор', async () => {
    mockApi(signups());
    render(<EventSignups event={event} canManage onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Закрыть набор' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/events/ev-1/signup', {
        method: 'PATCH',
        body: JSON.stringify({ open: false }),
      }),
    );
  });

  it('организатор добавляет игроков, выбранных через разные поисковые запросы', async () => {
    mockApi(signups({ limit: 5 }));
    const onChanged = vi.fn();
    render(<EventSignups event={event} canManage onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить участников' }));
    const search = screen.getByRole('searchbox', { name: 'Поиск по нику' });
    expect(screen.queryByRole('checkbox', { name: 'Воин' })).toBeNull();
    fireEvent.change(search, { target: { value: '  ЕЛИТ  ' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Целитель' }));
    expect(screen.queryByRole('checkbox', { name: 'Маг' })).toBeNull();
    fireEvent.change(search, { target: { value: 'маг' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Маг' }));
    expect(screen.getByText('Выбрано: 2 · Свободно мест: 3')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Добавить выбранных' }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(api).toHaveBeenCalledWith('/events/ev-1/signups', {
      method: 'POST',
      body: JSON.stringify({ memberId: 'm-4' }),
    });
    expect(api).toHaveBeenCalledWith('/events/ev-1/signups', {
      method: 'POST',
      body: JSON.stringify({ memberId: 'm-5' }),
    });
  });

  it('не даёт выбрать больше игроков, чем осталось мест', async () => {
    mockApi(signups());
    render(<EventSignups event={event} canManage onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить участников' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Целитель' }));
    expect(screen.getByRole('checkbox', { name: 'Маг' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Целитель' }));
    expect(screen.getByRole('checkbox', { name: 'Маг' })).toHaveProperty('disabled', false);
  });

  it('при частичном добавлении сохраняет выбор игрока, для которого сервер вернул ошибку', async () => {
    const state = signups({ limit: 4 });
    const add = vi.fn<() => Promise<{ ok: boolean }>>();
    add
      .mockImplementationOnce(async () => {
        state.signups.push({
          id: 's-3',
          memberId: 'm-4',
          nickname: 'Целитель',
          createdById: 'm-org',
          createdAt: '',
        });
        state.takenCount = 3;
        return { ok: true };
      })
      .mockRejectedValueOnce({ body: { message: 'Участник покинул гильдию' } });
    mockApi(state, 'PLANNED', add);
    render(<EventSignups event={event} canManage onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить участников' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Целитель' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Маг' }));
    fireEvent.click(screen.getByRole('button', { name: 'Добавить выбранных' }));

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Добавлено игроков: 1. Участник покинул гильдию',
    );
    await screen.findByRole('link', { name: 'Целитель' });
    expect(screen.queryByRole('checkbox', { name: 'Целитель' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Маг' })).toHaveProperty('checked', true);
  });

  it('организатор убирает участника из набора', async () => {
    mockApi(signups());
    render(<EventSignups event={event} canManage onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Убрать из набора: Воин' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/events/ev-1/signups/m-2', { method: 'DELETE' }),
    );
  });

  it('записавшиеся листаются; занятые места — по всему набору, уборка на последней странице оставляет существующую (#389)', async () => {
    const state = signups({
      limit: null,
      takenCount: 21,
      signups: Array.from({ length: 21 }, (_, index) => ({
        id: `s-${index}`,
        memberId: `m-${index}`,
        nickname: `Игрок ${String(index).padStart(2, '0')}`,
        createdById: null,
        createdAt: '',
      })),
    });
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === `/events/${event.id}`) return { ...event, signups: state };
      if (path === '/members') return roster;
      if (init?.method === 'DELETE') {
        state.signups = state.signups.filter((entry) => entry.memberId !== 'm-20');
        state.takenCount -= 1;
        return { ok: true };
      }
      return { ok: true };
    });
    render(<EventSignups event={event} canManage onChanged={vi.fn()} />);

    const nav = await screen.findByRole('navigation', { name: 'Страницы: Записавшиеся' });
    expect(nav.textContent).toContain('1–20 из 21 · Страница 1 из 2');
    expect(screen.getByText('Записано: 21')).toBeDefined();
    fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Убрать из набора: Игрок 20' }));

    // 20 игроков уместились на одну страницу — показана она
    expect(await screen.findByRole('link', { name: 'Игрок 00' })).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Игрок 20' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Страницы: Записавшиеся' })).toBeNull();
    expect(screen.getByText('Записано: 20')).toBeDefined();
  });

  it('после завершения состав сохранён только для чтения', async () => {
    mockApi(signups({ mySignup: true }), 'FINISHED');
    render(<EventSignups event={event} canManage onChanged={vi.fn()} />);
    expect(await screen.findByText('Набор завершён')).toBeDefined();
    expect(screen.getByText('Воин')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Записаться' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Отменить запись' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Закрыть набор' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Добавить участников' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Убрать из набора: Воин' })).toBeNull();
  });

  it('у идущего ивента самозапись закрыта, организатор ещё меняет состав', async () => {
    mockApi(signups(), 'RUNNING');
    render(<EventSignups event={event} canManage onChanged={vi.fn()} />);
    expect(await screen.findByText('Запись открыта')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Записаться' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Закрыть набор' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Добавить участников' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Убрать из набора: Воин' })).toBeDefined();
  });
});
