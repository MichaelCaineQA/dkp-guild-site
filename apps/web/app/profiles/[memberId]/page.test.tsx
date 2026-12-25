import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ProfilePage from './page';
import { api } from '../../../lib/api';
import { useSession } from '../../../components/session-context';
vi.mock('../../../lib/api', () => ({ api: vi.fn() }));
vi.mock('../../../components/session-context', () => ({ useSession: vi.fn() }));
vi.mock('next/navigation', () => ({ useParams: () => ({ memberId: 'm1' }) }));
const profile = {
  id: 'm1',
  nickname: 'Алистер',
  discord: 'alister',
  rank: 'MEMBER',
  combatRole: 'DPS',
  weapons: ['STAFF', 'WAND'],
  preferredItem: null,
  preferredItemChangedAt: null,
  preferredArchbossItem: null,
  preferredArchbossItemChangedAt: null,
  combatRoleChangedAt: null,
  balance: 75,
  recentEntries: [],
  loot: [],
  lootTotal: 0,
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useSession).mockReturnValue({
    user: {
      userId: 'u1',
      username: 'alister',
      memberId: 'm1',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    },
    loading: false,
    reload: vi.fn(),
  });
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === '/items/options') return [];
    return init?.method === 'PATCH' ? { ok: true } : profile;
  });
});
afterEach(cleanup);

it('старый профиль заполняет оружия без смены роли', async () => {
  vi.mocked(api).mockResolvedValueOnce({ ...profile, weapons: [] });
  render(<ProfilePage />);
  await screen.findByText('Профиль: Алистер');
  expect(screen.getByText(/Старые данные сохранены/)).toBeDefined();
  fireEvent.change(screen.getByLabelText('Первое оружие'), { target: { value: 'SPEAR' } });
  fireEvent.change(screen.getByLabelText('Второе оружие'), { target: { value: 'DAGGERS' } });
  fireEvent.change(screen.getByLabelText('Комментарий'), { target: { value: 'Заполняю оружия' } });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить профиль' }));
  expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Профиль сохранён');
  expect(api).toHaveBeenCalledWith('/profiles/m1', {
    method: 'PATCH',
    body: JSON.stringify({
      combatRole: 'DPS',
      weapons: ['SPEAR', 'DAGGERS'],
      avatar: null,
      avatarColor: null,
      comment: 'Заполняю оружия',
    }),
  });
});

it('смену ника отправляет PATCH с комментарием (аудит F03)', async () => {
  render(<ProfilePage />);
  await screen.findByText('Профиль: Алистер');
  fireEvent.change(screen.getByLabelText('Игровой ник'), { target: { value: 'Новенький' } });
  fireEvent.change(screen.getByLabelText('Комментарий'), {
    target: { value: 'Сменил ник в игре' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить профиль' }));
  expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Профиль сохранён');
  expect(api).toHaveBeenCalledWith('/profiles/m1', {
    method: 'PATCH',
    body: JSON.stringify({
      nickname: 'Новенький',
      avatar: null,
      avatarColor: null,
      comment: 'Сменил ник в игре',
    }),
  });
});

it('непривязанному аккаунту не загружает профиль', () => {
  vi.mocked(useSession).mockReturnValue({
    user: {
      userId: 'u2',
      username: 'guest',
      memberId: null,
      rank: null,
      isAdmin: false,
      blocked: false,
    },
    loading: false,
    reload: vi.fn(),
  });
  render(<ProfilePage />);
  expect(screen.getByText(/Профили доступны только членам/)).toBeDefined();
  expect(api).not.toHaveBeenCalled();
});

it('показывает профиль, баланс и сохраняет свою роль с комментарием', async () => {
  render(<ProfilePage />);
  expect(await screen.findByText('Профиль: Алистер')).toBeDefined();
  expect(screen.getByText('75')).toBeDefined();
  expect(screen.getByText('Операций пока нет')).toBeDefined();
  // Последние операции — вырезка: весь журнал игрока открывается ссылкой (#389).
  expect(screen.getByRole('link', { name: 'Весь журнал игрока' }).getAttribute('href')).toBe(
    '/dkp?memberId=m1',
  );
  fireEvent.change(screen.getByLabelText('Роль'), { target: { value: 'HEALER' } });
  fireEvent.change(screen.getByLabelText('Комментарий'), {
    target: { value: 'Перешёл на лечение' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить профиль' }));
  expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Профиль сохранён');
  expect(api).toHaveBeenCalledWith('/profiles/m1', {
    method: 'PATCH',
    body: JSON.stringify({
      combatRole: 'HEALER',
      weapons: ['STAFF', 'WAND'],
      avatar: null,
      avatarColor: null,
      comment: 'Перешёл на лечение',
    }),
  });
});

it('в чужом профиле нет формы самостоятельного редактирования', async () => {
  vi.mocked(useSession).mockReturnValue({
    user: {
      userId: 'u2',
      username: 'other',
      memberId: 'm2',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    },
    loading: false,
    reload: vi.fn(),
  });
  render(<ProfilePage />);
  await screen.findByText('Профиль: Алистер');
  expect(screen.queryByText('Изменить профиль')).toBeNull();
  expect(api).not.toHaveBeenCalledWith('/discord/profile');
});

it('в своём активном профиле загружает подписки Discord', async () => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/discord/profile') return { available: true, outbid: false, won: false };
    if (path === '/items/options') return [];
    return profile;
  });
  render(<ProfilePage />);
  expect(await screen.findByRole('heading', { name: 'Личные уведомления Discord' })).toBeDefined();
});

it.each([
  ['Океан', 'OCEAN'],
  ['Кружка пива', 'BEER_MUG'],
  ['Кальян со вкусом двойное яблоко', 'DOUBLE_APPLE'],
  ['Генерал деревенского сортира', 'OUTHOUSE_GENERAL'],
  ['Якорь', 'ANCHOR'],
  ['Краб', 'CRAB'],
  ['Ящик «200»', 'CRATE_200'],
  ['Rolls-Royce', 'ROLLS_ROYCE'],
  ['Салат', 'SALAD'],
])('сохраняет аватар «%s» и уведомляет шапку', async (label, id) => {
  const changed = vi.fn();
  window.addEventListener('profile:changed', changed);
  render(<ProfilePage />);
  await screen.findByText('Профиль: Алистер');
  fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(screen.getByLabelText('Синий'));
  fireEvent.change(screen.getByLabelText('Комментарий'), { target: { value: 'Новый аватар' } });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить профиль' }));
  await screen.findByRole('status');
  expect(api).toHaveBeenCalledWith(
    '/profiles/m1',
    expect.objectContaining({ body: expect.stringContaining(`"avatar":"${id}"`) }),
  );
  expect(changed).toHaveBeenCalledOnce();
  expect(api).toHaveBeenCalledWith(
    '/profiles/m1',
    expect.objectContaining({ body: expect.stringContaining('"avatarColor":"BLUE"') }),
  );
  window.removeEventListener('profile:changed', changed);
});

it('показывает 404 и сохраняет поля при ошибке изменения роли', async () => {
  vi.mocked(api).mockRejectedValueOnce({ status: 404 });
  const first = render(<ProfilePage />);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Игрок не найден');
  first.unmount();
  render(<ProfilePage />);
  await screen.findByText('Профиль: Алистер');
  vi.mocked(api).mockRejectedValueOnce({ status: 500 });
  fireEvent.change(screen.getByLabelText('Роль'), { target: { value: 'TANK' } });
  fireEvent.change(screen.getByLabelText('Комментарий'), { target: { value: 'Новая роль' } });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить профиль' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain('Не удалось сохранить'),
  );
  expect((screen.getByLabelText('Комментарий') as HTMLInputElement).value).toBe('Новая роль');
});

it('показывает полученный лут со стоимостью и ссылкой на лут-лог (#99)', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    ...profile,
    loot: [
      {
        awardId: 'w-1',
        lotId: 'a-1',
        itemName: 'Клинок зари',
        rarity: 'эпический',
        finalPrice: 225,
        markupPct: 50,
        discountPct: 0,
        eventId: 'e-1',
        eventName: 'Осада',
        eventStartsAt: '2026-11-09T18:00:00.000Z',
        createdAt: '2026-11-09T19:00:00.000Z',
      },
    ],
    lootTotal: 12,
  });
  render(<ProfilePage />);
  expect(await screen.findByText('Полученный лут')).toBeDefined();
  expect(screen.getByText('Клинок зари (эпический)')).toBeDefined();
  expect(screen.getByText('Осада')).toBeDefined();
  expect(screen.getByText('225 (+50%)')).toBeDefined();
  // всего выдач больше показанных — ссылка на полный лут-лог игрока
  const link = screen.getByRole('link', { name: /весь лут игрока в лут-логе/ });
  expect(link).toHaveProperty('href', expect.stringContaining('/auction?loot-member=m1'));
});

it('полученный лут: ожидающий выдачи помечен, «Когда» — момент передачи (#388)', async () => {
  const when = (iso: string) =>
    new Date(iso).toLocaleString('ru-RU', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  vi.mocked(api).mockResolvedValueOnce({
    ...profile,
    loot: [
      {
        awardId: 'w-1',
        lotId: 'a-1',
        itemName: 'Щит стража',
        rarity: null,
        finalPrice: 150,
        markupPct: 0,
        discountPct: 0,
        eventId: 'e-1',
        eventName: 'Осада',
        eventStartsAt: '2026-11-09T18:00:00.000Z',
        createdAt: '2026-11-09T19:00:00.000Z',
        lotStatus: 'CLOSED',
        handedOffAt: '2026-11-10T20:15:00.000Z',
      },
      {
        awardId: 'w-2',
        lotId: 'a-2',
        itemName: 'Клинок зари',
        rarity: 'эпический',
        finalPrice: 225,
        markupPct: 50,
        discountPct: 0,
        eventId: 'e-1',
        eventName: 'Осада',
        eventStartsAt: '2026-11-09T18:00:00.000Z',
        createdAt: '2026-11-11T19:00:00.000Z',
        lotStatus: 'PENDING_HANDOFF',
        handedOffAt: null,
      },
    ],
    lootTotal: 2,
  });
  render(<ProfilePage />);
  const awaiting = await screen.findByRole('row', { name: /Клинок зари/ });
  const delivered = screen.getByRole('row', { name: /Щит стража/ });

  expect(delivered.textContent).toContain(when('2026-11-10T20:15:00.000Z'));
  expect(delivered.textContent).not.toContain(when('2026-11-09T19:00:00.000Z'));
  expect(within(delivered).queryByText('Ожидает выдачи')).toBeNull();
  expect(awaiting.textContent).toContain(when('2026-11-11T19:00:00.000Z'));
  expect(within(awaiting).getByText('Ожидает выдачи').className).toContain('text-warning');
});

it('без выдач — пустое состояние блока лута', async () => {
  render(<ProfilePage />);
  await screen.findByText('Профиль: Алистер');
  expect(screen.getByText('Лута пока нет')).toBeDefined();
});

it('выбор предпочитаемого предмета уходит в PATCH с комментарием (#101)', async () => {
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === '/items/options') return [{ id: 'item-1', name: 'Клинок рассвета' }];
    return init?.method === 'PATCH' ? { ok: true } : profile;
  });
  render(<ProfilePage />);
  await screen.findByText('Профиль: Алистер');
  fireEvent.change(screen.getByLabelText('Желаемый предмет'), {
    target: { value: 'расСВЕТ' },
  });
  fireEvent.click(await screen.findByRole('option', { name: 'Клинок рассвета' }));
  fireEvent.change(screen.getByLabelText('Комментарий'), { target: { value: 'Мой предмет' } });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить профиль' }));
  await screen.findByRole('status');
  expect(api).toHaveBeenCalledWith('/profiles/m1', {
    method: 'PATCH',
    body: JSON.stringify({
      avatar: null,
      avatarColor: null,
      preferredItemId: 'item-1',
      comment: 'Мой предмет',
    }),
  });
});

it('отказ кулдауна с сервера показывается в форме (#101)', async () => {
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === '/items/options') return [{ id: 'item-1', name: 'Клинок рассвета' }];
    if (init?.method === 'PATCH')
      throw { status: 409, body: { message: 'Предпочитаемый предмет можно менять раз в 14 дн.' } };
    return profile;
  });
  render(<ProfilePage />);
  await screen.findByText('Профиль: Алистер');
  fireEvent.change(screen.getByLabelText('Желаемый предмет'), {
    target: { value: 'рассвета' },
  });
  fireEvent.click(await screen.findByRole('option', { name: 'Клинок рассвета' }));
  fireEvent.change(screen.getByLabelText('Комментарий'), { target: { value: 'Мой предмет' } });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить профиль' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('раз в 14 дн.'));
});

it('два списка желаемого: обычный без архибоссов, второй — только архибоссы (#208)', async () => {
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === '/items/options')
      return [
        { id: 'item-1', name: 'Клинок рассвета', isArchboss: false },
        { id: 'item-arch', name: 'Боевой клинок Тевента', isArchboss: true },
      ];
    return init?.method === 'PATCH' ? { ok: true } : profile;
  });
  render(<ProfilePage />);
  await screen.findByText('Профиль: Алистер');
  fireEvent.change(screen.getByLabelText('Желаемый предмет'), { target: { value: 'клинок' } });
  const regular = await screen.findByRole('listbox', { name: 'Желаемый предмет' });
  expect(within(regular).getByRole('option', { name: 'Клинок рассвета' })).toBeDefined();
  expect(within(regular).queryByRole('option', { name: /Тевента/ })).toBeNull();

  fireEvent.mouseDown(screen.getByLabelText('Желаемое архибосс-оружие'));
  fireEvent.change(screen.getByLabelText('Желаемое архибосс-оружие'), {
    target: { value: 'клинок' },
  });
  const archboss = await screen.findByRole('listbox', { name: 'Желаемое архибосс-оружие' });
  expect(within(archboss).queryByRole('option', { name: /рассвета/ })).toBeNull();
  fireEvent.click(within(archboss).getByRole('option', { name: /Тевента/ }));
  fireEvent.change(screen.getByLabelText('Комментарий'), {
    target: { value: 'Хочу клинок Тевента' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить профиль' }));
  await screen.findByRole('status');
  expect(api).toHaveBeenCalledWith('/profiles/m1', {
    method: 'PATCH',
    body: JSON.stringify({
      avatar: null,
      avatarColor: null,
      preferredArchbossItemId: 'item-arch',
      comment: 'Хочу клинок Тевента',
    }),
  });
});
