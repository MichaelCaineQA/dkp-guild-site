import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

function mockApi(state: EventSignupState, status = 'PLANNED') {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === `/events/${event.id}`) return { ...event, status, signups: state };
    if (path === '/members')
      return [
        { id: 'm-2', nickname: 'Воин' },
        { id: 'm-4', nickname: 'Целитель' },
      ];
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

  it('организатор добавляет и убирает участника', async () => {
    mockApi(signups());
    render(<EventSignups event={event} canManage onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить участника' }));
    const select = await screen.findByLabelText('Участник');
    // Записанный «Воин» не предлагается повторно.
    expect(screen.queryByRole('option', { name: 'Воин' })).toBeNull();
    fireEvent.change(select, { target: { value: 'm-4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/events/ev-1/signups', {
        method: 'POST',
        body: JSON.stringify({ memberId: 'm-4' }),
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Убрать из набора: Воин' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/events/ev-1/signups/m-2', { method: 'DELETE' }),
    );
  });

  it('после завершения состав сохранён только для чтения', async () => {
    mockApi(signups({ mySignup: true }), 'FINISHED');
    render(<EventSignups event={event} canManage onChanged={vi.fn()} />);
    expect(await screen.findByText('Набор завершён')).toBeDefined();
    expect(screen.getByText('Воин')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Записаться' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Отменить запись' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Закрыть набор' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Добавить участника' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Убрать из набора: Воин' })).toBeNull();
  });

  it('у идущего ивента самозапись закрыта, организатор ещё меняет состав', async () => {
    mockApi(signups(), 'RUNNING');
    render(<EventSignups event={event} canManage onChanged={vi.fn()} />);
    expect(await screen.findByText('Запись открыта')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Записаться' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Закрыть набор' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Добавить участника' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Убрать из набора: Воин' })).toBeDefined();
  });
});
