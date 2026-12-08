import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LootLog } from './loot-log';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({ api: vi.fn() }));

const members = [
  { id: 'm-1', nickname: 'Воин' },
  { id: 'm-2', nickname: 'Целитель' },
];
const events = [
  { id: 'e-1', name: 'Осада', startsAt: '2026-11-09T18:00:00.000Z' },
  { id: 'e-2', name: 'Поход', startsAt: '2026-11-10T18:00:00.000Z' },
];
const items = [{ id: 'i-1', name: 'Клинок зари' }];

const row = (over: Record<string, unknown> = {}) => ({
  awardId: 'w-1',
  lotId: 'a-1',
  itemId: 'i-1',
  itemName: 'Клинок зари',
  rarity: 'эпический',
  winnerId: 'm-1',
  winnerName: 'Воин',
  finalPrice: 225,
  markupPct: 50,
  eventId: 'e-1',
  eventName: 'Осада',
  eventStartsAt: '2026-11-09T18:00:00.000Z',
  createdAt: '2026-11-09T19:00:00.000Z',
  ...over,
});

beforeEach(() => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/members') return members;
    if (path === '/events') return events;
    if (path === '/items/options') return items;
    if (path === '/items/i-1') return { name: 'Клинок зари', rarity: 'Редкий', slot: 'Оружие' };
    return { entries: [row()], total: 1 };
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('показывает выдачи: предмет, получатель, событие, стоимость с наценкой', async () => {
  render(<LootLog />);
  // ячейки, а не опции фильтров с теми же названиями
  expect(await screen.findByRole('cell', { name: /Клинок зари/ })).toBeDefined();
  expect(screen.getByRole('cell', { name: 'Воин' })).toBeDefined();
  expect(screen.getByRole('cell', { name: 'Осада' })).toBeDefined();
  expect(screen.getByText('225')).toBeDefined();
  expect(screen.getByText('+50%')).toBeDefined();
  // получатель — ссылка на профиль
  expect(screen.getByRole('link', { name: 'Воин' })).toHaveProperty(
    'href',
    expect.stringContaining('/profiles/m-1'),
  );
});

it('выдача лота вне ивента помечается «Хранилище гильдии» (#137)', async () => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/members') return members;
    if (path === '/events') return events;
    if (path === '/items/options') return items;
    return {
      entries: [row({ eventId: null, eventName: null, eventStartsAt: null })],
      total: 1,
    };
  });
  render(<LootLog />);
  expect(await screen.findByText('Хранилище гильдии')).toBeDefined();
  expect(screen.queryByRole('cell', { name: 'Осада' })).toBeNull();
});

it('показывает карточку предмета из строки лут-лога', async () => {
  render(<LootLog />);
  const cell = await screen.findByRole('cell', { name: /Клинок зари/ });

  fireEvent.mouseEnter(within(cell).getByText('Клинок зари'));

  expect(
    await within(await screen.findByRole('tooltip')).findByText('Редкий · Оружие'),
  ).toBeTruthy();
});

it('фильтр по игроку уходит в запрос, сброс возвращает все', async () => {
  render(<LootLog />);
  await screen.findByRole('cell', { name: /Клинок зари/ });

  fireEvent.change(screen.getByLabelText('Фильтр по игроку'), { target: { value: 'm-2' } });
  await waitFor(() => {
    expect(api).toHaveBeenLastCalledWith(expect.stringContaining('memberId=m-2'));
  });

  fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
  await waitFor(() => {
    expect(api).toHaveBeenLastCalledWith(expect.not.stringContaining('memberId='));
  });
});

it('событие и предмет фильтруются вместе с игроком', async () => {
  render(<LootLog />);
  await screen.findByRole('cell', { name: /Клинок зари/ });

  fireEvent.change(screen.getByLabelText('Фильтр по событию'), { target: { value: 'e-2' } });
  fireEvent.change(screen.getByLabelText('Фильтр по предмету'), { target: { value: 'i-1' } });
  fireEvent.change(screen.getByLabelText('Фильтр по игроку'), { target: { value: 'm-1' } });
  await waitFor(() => {
    const call = vi.mocked(api).mock.calls.at(-1)?.[0] ?? '';
    expect(call).toContain('memberId=m-1');
    expect(call).toContain('eventId=e-2');
    expect(call).toContain('itemId=i-1');
  });
});

it('пустое состояние без фильтров и с фильтрами — разные подсказки', async () => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/members') return members;
    if (path === '/events') return events;
    if (path === '/items/options') return items;
    return { entries: [], total: 0 };
  });
  render(<LootLog />);
  expect(await screen.findByText(/Лута пока нет/)).toBeDefined();

  fireEvent.change(screen.getByLabelText('Фильтр по игроку'), { target: { value: 'm-2' } });
  expect(await screen.findByText('По этим фильтрам лута нет')).toBeDefined();
});

it('страницы — общей навигацией; смена фильтра открывает первую (#389)', async () => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/members') return members;
    if (path === '/events') return events;
    if (path === '/items/options') return items;
    return { entries: [row()], total: 120 };
  });
  render(<LootLog />);
  const nav = await screen.findByRole('navigation', { name: 'Страницы: Лут-лог' });
  expect(nav.textContent).toContain('1–50 из 120 · Страница 1 из 3');
  expect((within(nav).getByRole('button', { name: 'Назад' }) as HTMLButtonElement).disabled).toBe(
    true,
  );

  fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
  await waitFor(() =>
    expect(api).toHaveBeenLastCalledWith('/auctions/loot-log?limit=50&offset=50'),
  );
  // На время загрузки страницы навигация снимается — ищем заново.
  const second = await screen.findByRole('navigation', { name: 'Страницы: Лут-лог' });
  expect(second.textContent).toContain('51–100 из 120 · Страница 2 из 3');

  fireEvent.change(screen.getByLabelText('Фильтр по игроку'), { target: { value: 'm-2' } });
  await waitFor(() =>
    expect(api).toHaveBeenLastCalledWith('/auctions/loot-log?limit=50&offset=0&memberId=m-2'),
  );
  await waitFor(() =>
    expect(screen.getByRole('navigation', { name: 'Страницы: Лут-лог' }).textContent).toContain(
      'Страница 1 из 3',
    ),
  );
});

it('ошибка загрузки — сообщение и повтор той же страницы (#389)', async () => {
  let fail = true;
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/members') return members;
    if (path === '/events') return events;
    if (path === '/items/options') return items;
    if (fail) throw new Error('offline');
    return { entries: [row()], total: 1 };
  });
  render(<LootLog />);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Не удалось загрузить лут-лог');
  expect(screen.queryByRole('table')).toBeNull();

  fail = false;
  fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }));
  expect(await screen.findByRole('cell', { name: /Клинок зари/ })).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('navigation', { name: 'Страницы: Лут-лог' }).textContent).toContain(
    '1–1 из 1 · Страница 1 из 1',
  );
});

it('«Когда» — момент передачи; ожидающий выдачи лот помечен (#388)', async () => {
  const when = (iso: string) =>
    new Date(iso).toLocaleString('ru-RU', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/members') return members;
    if (path === '/events') return events;
    if (path === '/items/options') return items;
    return {
      entries: [
        row({
          awardId: 'w-2',
          lotId: 'a-2',
          itemName: 'Щит стража',
          winnerId: 'm-2',
          winnerName: 'Целитель',
          lotStatus: 'CLOSED',
          createdAt: '2026-11-09T19:00:00.000Z',
          handedOffAt: '2026-11-10T20:15:00.000Z',
        }),
        row({ lotStatus: 'PENDING_HANDOFF', handedOffAt: null }),
      ],
      total: 2,
    };
  });
  render(<LootLog />);

  const delivered = await screen.findByRole('row', { name: /Щит стража/ });
  const awaiting = screen.getByRole('row', { name: /Клинок зари/ });
  // подтверждённая передача — временем подтверждения, а не записи выдачи
  expect(delivered.textContent).toContain(when('2026-11-10T20:15:00.000Z'));
  expect(delivered.textContent).not.toContain(when('2026-11-09T19:00:00.000Z'));
  expect(within(delivered).queryByText('Ожидает выдачи')).toBeNull();
  // ожидающей выдаче времени передачи нет — время записи, с пометкой
  expect(awaiting.textContent).toContain(when('2026-11-09T19:00:00.000Z'));
  expect(within(awaiting).getByText('Ожидает выдачи').className).toContain('text-warning');
});
