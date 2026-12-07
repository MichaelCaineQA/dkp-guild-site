import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CreateEventDialog } from './create-event-dialog';
import { api } from '../lib/api';
import { useSession } from './session-context';
import type { SessionUser } from '@dkp/shared';

vi.mock('../lib/api', () => ({ api: vi.fn() }));
vi.mock('./session-context', () => ({ useSession: vi.fn() }));

const OFFICER = {
  userId: 'u-officer',
  username: 'Офицер',
  memberId: 'm-officer',
  rank: 'OFFICER' as const,
  isAdmin: false,
  blocked: false,
};
const MEMBER = { ...OFFICER, rank: 'MEMBER' as const };
let currentUser: SessionUser;

beforeEach(() => {
  vi.clearAllMocks();
  currentUser = OFFICER;
  vi.mocked(useSession).mockReturnValue({
    user: OFFICER,
    loading: false,
    reload: vi.fn(),
  } as ReturnType<typeof useSession>);
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/auth/me') return { user: currentUser };
    if (path === '/event-types') return [{ id: 'type-1', name: 'Гильдбосс' }];
    if (path === '/members') return [{ id: 'member-1', nickname: 'Рейд-лид' }];
    if (path === '/org/roster')
      return {
        groups: [
          { id: 'kp-1', name: 'Первая КП', packs: [{ id: 'pack-1', name: 'Первый пак' }] },
          { id: 'kp-2', name: 'Вторая КП', packs: [{ id: 'pack-2', name: 'Второй пак' }] },
        ],
      };
    return { created: 4 };
  });
});
afterEach(cleanup);

async function fillForm() {
  await screen.findByRole('option', { name: 'Гильдбосс' });
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Принять' }).hasAttribute('disabled')).toBe(false),
  );
  fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Сбор гильдии' } });
  fireEvent.change(screen.getByLabelText('Тип ивента'), { target: { value: 'type-1' } });
  fireEvent.change(screen.getByLabelText('Рейд-лид'), { target: { value: 'member-1' } });
  fireEvent.change(screen.getByLabelText('Начало'), { target: { value: '2026-11-10T20:00' } });
  fireEvent.change(screen.getByLabelText('Плата ДКП'), { target: { value: '10' } });
}

describe('создание ивента', () => {
  it('фильтрует паки по КП и передаёт выбранный состав', async () => {
    render(<CreateEventDialog onClose={vi.fn()} onCreated={vi.fn()} />);
    await fillForm();
    fireEvent.change(screen.getByLabelText('Состав'), { target: { value: 'PACK' } });
    fireEvent.change(screen.getByLabelText('КП'), { target: { value: 'kp-1' } });
    expect(screen.queryByRole('option', { name: 'Второй пак' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Пак'), { target: { value: 'pack-1' } });
    fireEvent.change(screen.getByLabelText('КП'), { target: { value: 'kp-2' } });
    expect((screen.getByLabelText('Пак') as HTMLSelectElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Пак'), { target: { value: 'pack-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Принять' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/events', expect.anything()));
    const call = vi.mocked(api).mock.calls.find(([path]) => path === '/events')!;
    expect(JSON.parse(call[1]!.body as string)).toMatchObject({
      scope: 'PACK',
      kpId: 'kp-2',
      packId: 'pack-2',
    });
  });
  it('отправляет местное время в UTC и сообщает об успешном создании', async () => {
    const onCreated = vi.fn();
    render(<CreateEventDialog series={false} onClose={vi.fn()} onCreated={onCreated} />);
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: 'Принять' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const call = vi.mocked(api).mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(call[0]).toBe('/events');
    const body = JSON.parse(call[1]!.body as string);
    expect(body.startsAt).toBe(new Date('2026-11-10T20:00').toISOString());
    expect(new Date(body.endsAt).getTime() - new Date(body.startsAt).getTime()).toBe(3_600_000);
    expect(body.name).toBe('Сбор гильдии');
    expect(body.dkpReward).toBe(10);
    expect(body.raidLeadId).toBe('member-1');
    expect(body.raidLeadBonusPercent).toBe(10);
  });

  it('предпросмотр серии совпадает с параметрами отправки, день старта включён', async () => {
    render(<CreateEventDialog series onClose={vi.fn()} onCreated={vi.fn()} />);
    await fillForm();
    fireEvent.change(screen.getByLabelText('Дата окончания серии'), {
      target: { value: '2026-11-23' },
    });
    fireEvent.click(screen.getByLabelText('Чт'));
    expect(screen.getByText('Ближайшие повторения (4)')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Принять' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/events/series', expect.anything()));
    const call = vi.mocked(api).mock.calls.find(([path]) => path === '/events/series')!;
    const body = JSON.parse(call[1]!.body as string);
    expect(body.repeat).toBe('WEEKLY');
    expect(body.until).toBe(new Date('2026-11-23T23:59:59.999').toISOString());
    expect(body.weekdays).toContain(new Date(body.startsAt).getUTCDay());
    expect(body.raidLeadBonusPercent).toBe(10);
  });

  it('сохраняет форму при ошибке API и блокирует повторную отправку в процессе', async () => {
    const onCreated = vi.fn();
    render(<CreateEventDialog series={false} onClose={vi.fn()} onCreated={onCreated} />);
    await fillForm();
    let rejectRequest!: (reason: unknown) => void;
    vi.mocked(api).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectRequest = reject;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Принять' }));
    expect(screen.getByRole('button', { name: 'Сохранение…' }).hasAttribute('disabled')).toBe(true);
    rejectRequest({ status: 403 });
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Нет прав на создание ивентов.',
    );
    expect(onCreated).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Плата ДКП') as HTMLInputElement).value).toBe('10');
  });
});

it('единая форма создаёт ежедневную серию по включительной дате окончания', async () => {
  const onCreated = vi.fn();
  render(<CreateEventDialog onClose={vi.fn()} onCreated={onCreated} />);
  await fillForm();
  fireEvent.change(screen.getByLabelText('Повторять'), { target: { value: 'DAILY' } });
  fireEvent.change(screen.getByLabelText('Дата окончания серии'), {
    target: { value: '2026-11-13' },
  });
  expect(screen.getByText('Ближайшие повторения (4)')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Принять' }));
  await waitFor(() => expect(onCreated).toHaveBeenCalled());
  const request = vi.mocked(api).mock.calls.find(([path]) => path === '/events/series')!;
  const body = JSON.parse(request[1]!.body as string);
  expect(body.repeat).toBe('DAILY');
  expect(body.until).toBe(new Date('2026-11-13T23:59:59.999').toISOString());
});

it('создаёт серию без даты окончания с новым контрактом частоты', async () => {
  const onCreated = vi.fn();
  render(<CreateEventDialog onClose={vi.fn()} onCreated={onCreated} />);
  await fillForm();
  fireEvent.change(screen.getByLabelText('Повторять'), { target: { value: 'MONTHLY' } });
  fireEvent.click(screen.getByLabelText('Без даты окончания'));
  fireEvent.click(screen.getByRole('button', { name: 'Принять' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/events/series', expect.anything()));
  const call = vi.mocked(api).mock.calls.find(([path]) => path === '/events/series')!;
  const body = JSON.parse(call[1]!.body as string);
  expect(body).toMatchObject({
    repeat: 'MONTHLY',
    interval: 1,
    monthPattern: 'DATE',
    weekdays: [new Date(body.startsAt).getDay()],
  });
  expect(body.until).toBeNull();
  expect(body.offsetMinutes).toBe(0 - new Date('2026-11-10T20:00').getTimezoneOffset());
  expect(onCreated).toHaveBeenCalledWith(expect.any(Date), 'Создана серия без даты окончания');
});

describe('режим участия (#354)', () => {
  it.each(['GUILD_LEADER', 'ADMIN', 'OFFICER'] as const)(
    '%s может выбрать режим участия',
    async (rank) => {
      currentUser = { ...OFFICER, rank };
      render(<CreateEventDialog onClose={vi.fn()} onCreated={vi.fn()} />);
      const select = (await screen.findByLabelText('Режим участия')) as HTMLSelectElement;
      expect(select.disabled).toBe(false);
      expect(select.value).toBe('MANDATORY');
      fireEvent.change(select, { target: { value: 'VOLUNTARY' } });
      expect(select.value).toBe('VOLUNTARY');
    },
  );

  it('резервный админ создаёт добровольный ивент с выбранным РЛ', async () => {
    currentUser = { ...OFFICER, isAdmin: true, memberId: null, rank: null };
    render(<CreateEventDialog onClose={vi.fn()} onCreated={vi.fn()} />);
    const select = (await screen.findByLabelText('Режим участия')) as HTMLSelectElement;
    expect(select.disabled).toBe(false);
    fireEvent.change(select, { target: { value: 'VOLUNTARY' } });
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Таргон' } });
    fireEvent.change(screen.getByLabelText('Тип ивента'), { target: { value: 'type-1' } });
    fireEvent.change(screen.getByLabelText('Начало'), { target: { value: '2026-11-10T20:00' } });
    fireEvent.change(screen.getByLabelText('Рейд-лид'), { target: { value: 'member-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Принять' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/events', expect.anything()));
    const call = vi.mocked(api).mock.calls.find(([path]) => path === '/events')!;
    expect(JSON.parse(call[1]!.body as string)).toMatchObject({
      participation: 'VOLUNTARY',
      raidLeadId: 'member-1',
    });
  });

  it('для добровольного скрыты плата ДКП, повторы, состав и РЛ; видны лимит и «Открытая запись»', async () => {
    render(<CreateEventDialog onClose={vi.fn()} onCreated={vi.fn()} />);
    await screen.findByRole('option', { name: 'Гильдбосс' });
    expect(screen.getByLabelText('Плата ДКП')).toBeDefined();
    fireEvent.change(screen.getByLabelText('Режим участия'), { target: { value: 'VOLUNTARY' } });
    expect(screen.queryByLabelText('Плата ДКП')).toBeNull();
    expect(screen.queryByLabelText('Повторять')).toBeNull();
    expect(screen.queryByLabelText('Рейд-лид')).toBeNull();
    expect(screen.queryByLabelText('Состав')).toBeNull();
    expect(screen.getByLabelText('Лимит мест (необязательно)')).toBeDefined();
    expect(screen.getByLabelText('Открытая запись')).toBeDefined();
  });

  it('добровольный отправляется без платы и РЛ, с лимитом и закрытой записью', async () => {
    const onCreated = vi.fn();
    render(<CreateEventDialog onClose={vi.fn()} onCreated={onCreated} />);
    await screen.findByRole('option', { name: 'Гильдбосс' });
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Таргон' } });
    fireEvent.change(screen.getByLabelText('Тип ивента'), { target: { value: 'type-1' } });
    fireEvent.change(screen.getByLabelText('Начало'), { target: { value: '2026-11-10T20:00' } });
    fireEvent.change(screen.getByLabelText('Режим участия'), { target: { value: 'VOLUNTARY' } });
    fireEvent.change(screen.getByLabelText('Лимит мест (необязательно)'), {
      target: { value: '5' },
    });
    fireEvent.click(screen.getByLabelText('Открытая запись'));
    fireEvent.click(screen.getByRole('button', { name: 'Принять' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const call = vi.mocked(api).mock.calls.find(([path]) => path === '/events')!;
    const body = JSON.parse(call[1]!.body as string);
    expect(body).toMatchObject({
      participation: 'VOLUNTARY',
      scope: 'GUILD',
      signupLimit: 5,
      signupOpen: false,
    });
    expect(body.dkpReward).toBeUndefined();
    expect(body.raidLeadId).toBeUndefined();
    expect(body.raidLeadBonusPercent).toBeUndefined();
    expect(body.repeat).toBeUndefined();
  });

  it('передаёт явный нулевой бонус РЛ', async () => {
    render(<CreateEventDialog onClose={vi.fn()} onCreated={vi.fn()} />);
    await fillForm();
    fireEvent.change(screen.getByLabelText('Бонус РЛ, %'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Принять' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/events', expect.anything()));
    const call = vi.mocked(api).mock.calls.find(([path]) => path === '/events')!;
    expect(JSON.parse(call[1]!.body as string).raidLeadBonusPercent).toBe(0);
  });

  it('рядовому доступен только добровольный режим, выбран по умолчанию', async () => {
    vi.mocked(useSession).mockReturnValue({
      user: {
        userId: 'u-member',
        username: 'Рядовой',
        memberId: 'm-member',
        rank: 'MEMBER' as const,
        isAdmin: false,
        blocked: false,
      },
      loading: false,
      reload: vi.fn(),
    } as ReturnType<typeof useSession>);
    currentUser = MEMBER;
    render(<CreateEventDialog onClose={vi.fn()} onCreated={vi.fn()} />);
    const select = (await screen.findByLabelText('Режим участия')) as HTMLSelectElement;
    expect(select.value).toBe('VOLUNTARY');
    expect(select.disabled).toBe(true);
    expect(screen.queryByRole('option', { name: 'Обязательный' })).toBeNull();
    expect(screen.queryByLabelText('Плата ДКП')).toBeNull();
  });

  it('после понижения до рядового открывает форму только для добровольного ивента', async () => {
    // Открытая вкладка ещё хранит офицерскую сессию, сервер уже вернул новый ранг.
    currentUser = MEMBER;
    render(<CreateEventDialog onClose={vi.fn()} onCreated={vi.fn()} />);

    await screen.findByRole('option', { name: 'Гильдбосс' });
    expect(screen.queryByRole('option', { name: 'Обязательный' })).toBeNull();
    expect(screen.getByLabelText('Режим участия')).toHaveProperty('value', 'VOLUNTARY');
  });
});
