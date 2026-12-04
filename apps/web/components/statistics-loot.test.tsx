import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LootStatisticsReport } from '@dkp/shared';
import { StatisticsLootTab } from './statistics-loot';
import { lootReportFixture, statisticsApiMock } from './statistics-fixtures';
import { api } from '../lib/api';
import { useSession } from './session-context';

// API_URL_VALUE нужен CsvButton (ui/charts): без экспорта мок ломает скачивание.
vi.mock('../lib/api', () => ({ api: vi.fn(), API_URL_VALUE: '/api' }));
vi.mock('./session-context', () => ({ useSession: vi.fn() }));
vi.mock('./event-card', () => ({ EventCard: vi.fn(() => <div>Карточка ивента</div>) }));

const QUERY = { from: '2026-12-01', to: '2026-12-31' };
const OPTIONS = {
  kps: [{ id: 'kp1', name: 'КП Альфа', packs: [{ id: 'p1', name: 'Пак Один' }] }],
  eventTypes: [{ id: 't1', name: 'Гильдбосс' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useSession).mockReturnValue({
    user: {
      userId: 'u',
      username: 'Тест',
      memberId: 'm1',
      rank: 'MEMBER',
      isAdmin: false,
      blocked: false,
    },
    loading: false,
    reload: vi.fn(),
  });
});
afterEach(cleanup);

function renderTab(report: LootStatisticsReport = lootReportFixture()) {
  const mock = statisticsApiMock({ loot: report });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  render(<StatisticsLootTab query={QUERY} focus={null} options={OPTIONS} />);
  return mock;
}

it('«Выпало»: предмет с долей от всей выборки и раскрытие по ивентам', async () => {
  renderTab();
  expect(await screen.findByText('Выпавшие предметы')).toBeDefined();
  expect(screen.getByText(/Всего выпадений: 4/)).toBeDefined();
  const row = screen.getByRole('row', { name: /Детали выпадений: Клинок зари/ });
  expect(row.textContent).toContain('75%');
  fireEvent.click(row);
  // Детали: дата выпадения, ивент, лот со статусом.
  expect(screen.getByText(/Лот закрыт/)).toBeDefined();
  expect(screen.getByRole('button', { name: 'Вечерний гильдбосс' })).toBeDefined();
});

it('нераспределённый дроп объясняется статусом лота, «не выставлялся» тоже виден', async () => {
  renderTab(
    lootReportFixture({
      dropped: {
        totals: { drops: 2, items: 1 },
        items: [
          {
            itemId: 'i1',
            itemName: 'Клинок зари',
            rarity: null,
            slot: null,
            isArchboss: false,
            count: 2,
            sharePct: 100,
            details: [
              {
                id: 'drop-open',
                occurredAt: '2026-12-02T12:00:00.000Z',
                eventId: 'e1',
                eventName: 'Вечерний гильдбосс',
                eventStartsAt: '2026-12-05T18:00:00.000Z',
                eventTypeId: 't1',
                eventTypeName: 'Гильдбосс',
                mode: 'PVE',
                packId: null,
                kpId: null,
                teamStatus: 'KNOWN',
                lotId: 'a-open',
                lotStatus: 'OPEN',
              },
              {
                id: 'drop-nolot',
                occurredAt: '2026-12-03T12:00:00.000Z',
                eventId: null,
                eventName: null,
                eventStartsAt: null,
                eventTypeId: null,
                eventTypeName: null,
                mode: null,
                packId: null,
                kpId: null,
                teamStatus: 'KNOWN',
                lotId: null,
                lotStatus: null,
              },
            ],
          },
        ],
        withoutEvent: { totals: { drops: 0, items: 0 }, items: [] },
      },
    }),
  );
  fireEvent.click(await screen.findByRole('row', { name: /Детали выпадений: Клинок зари/ }));
  expect(screen.getByText('Лот ещё разыгрывается')).toBeDefined();
  expect(screen.getByText('не выставлялся')).toBeDefined();
  expect(screen.getByText('Без ивента (хранилище)')).toBeDefined();
});

it('дроп лота в ожидании выдачи объясняется отдельным статусом (#388)', async () => {
  renderTab(
    lootReportFixture({
      dropped: {
        totals: { drops: 1, items: 1 },
        items: [
          {
            itemId: 'i1',
            itemName: 'Клинок зари',
            rarity: null,
            slot: null,
            isArchboss: false,
            count: 1,
            sharePct: 100,
            details: [
              {
                id: 'drop-pending',
                occurredAt: '2026-12-02T12:00:00.000Z',
                eventId: 'e1',
                eventName: 'Вечерний гильдбосс',
                eventStartsAt: '2026-12-05T18:00:00.000Z',
                eventTypeId: 't1',
                eventTypeName: 'Гильдбосс',
                mode: 'PVE',
                packId: null,
                kpId: null,
                teamStatus: 'KNOWN',
                lotId: 'a-pending',
                lotStatus: 'PENDING_HANDOFF',
              },
            ],
          },
        ],
        withoutEvent: { totals: { drops: 0, items: 0 }, items: [] },
      },
    }),
  );
  fireEvent.click(await screen.findByRole('row', { name: /Детали выпадений: Клинок зари/ }));
  // победитель определён, предмет ещё не передан — это не «закрыт» и не «разыгрывается»
  expect(screen.getByText('Предмет ждёт выдачи')).toBeDefined();
  expect(screen.queryByText('Лот закрыт')).toBeNull();
  expect(screen.queryByText('Лот ещё разыгрывается')).toBeNull();
});

it('переключение «Получено» сохраняет условия: цена и связи из API', async () => {
  renderTab();
  await screen.findByText('Выпавшие предметы');
  fireEvent.click(screen.getByRole('button', { name: 'Получено' }));
  await screen.findByText('Выдачи');
  expect(screen.getByText(/Получено предметов: 1/)).toBeDefined();
  expect(screen.getAllByText('150 ДКП').length).toBeGreaterThan(0);
  // Получатель — ссылка в профиль; лот — ссылка на аукцион.
  const profileLinks = screen.getAllByRole('link', { name: 'Игрок Один' });
  expect(profileLinks.length).toBeGreaterThan(0);
  expect(profileLinks[0]!.getAttribute('href')).toBe('/profiles/m1');
  expect(screen.getByRole('link', { name: 'лот' }).getAttribute('href')).toBe('/auction');
  // Дата получения отличается от даты выпадения — подпись представления.
  expect(screen.getByText(/фактические выдачи по дате выдачи/)).toBeDefined();
});

it('итоги по получателям: разрезы игрок/пак/КП с числом и суммой', async () => {
  renderTab();
  fireEvent.click(await screen.findByRole('button', { name: 'Получено' }));
  await screen.findByText('Итоги по получателям');
  // Разрез «Игроки» активен: итоговая таблица с колонкой получателя.
  expect(screen.getAllByRole('columnheader', { name: 'Получатель' }).length).toBeGreaterThan(1);
  fireEvent.click(screen.getByRole('button', { name: 'Паки' }));
  const packRow = await screen.findByRole('row', { name: /Пак Один/ });
  expect(packRow.textContent).toContain('150');
  fireEvent.click(screen.getByRole('button', { name: 'КП' }));
  expect(await screen.findByRole('row', { name: /КП Альфа/ })).toBeDefined();
});

it('«Без ивента» в обоих представлениях отдельно от выборки', async () => {
  renderTab(
    lootReportFixture({
      dropped: {
        totals: { drops: 4, items: 2 },
        items: [],
        withoutEvent: {
          totals: { drops: 1, items: 1 },
          items: [
            {
              itemId: 'i3',
              itemName: 'Сундук хранилища',
              rarity: null,
              slot: null,
              isArchboss: false,
              count: 1,
              sharePct: 100,
              details: [],
            },
          ],
        },
      },
    }),
  );
  await screen.findByText('Выпало без ивента');
  expect(screen.getByText(/в топ выпадений не входят/)).toBeDefined();
  expect(screen.getByText('Сундук хранилища')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Получено' }));
  await screen.findByText('Получено без ивента');
});

it('срез предмета из обзора раскрывает его строку; срез представления выбирает вид', async () => {
  const mock = statisticsApiMock({ loot: lootReportFixture() });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  const { rerender } = render(
    <StatisticsLootTab
      query={QUERY}
      focus={{ kind: 'lootItem', itemId: 'i1', name: 'Клинок зари' }}
      options={OPTIONS}
    />,
  );
  await screen.findByText('Ивент'); // колонка деталей раскрытой строки
  rerender(
    <StatisticsLootTab
      query={QUERY}
      focus={{ kind: 'lootView', view: 'awarded' }}
      options={OPTIONS}
    />,
  );
  await screen.findByText('Выдачи');
});

it('пустая выборка, ошибка и повтор различимы', async () => {
  let failed = true;
  const mock = statisticsApiMock({
    loot: () => (failed ? Promise.reject(new Error('offline')) : lootReportFixture()),
  });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  render(<StatisticsLootTab query={QUERY} focus={null} options={OPTIONS} />);
  await screen.findByRole('alert');
  failed = false;
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
  await screen.findByText('Выпавшие предметы');
  // Пустой отчёт: без ошибки — нули и «Нет данных».
  const empty = statisticsApiMock({
    loot: lootReportFixture({
      dropped: {
        totals: { drops: 0, items: 0 },
        items: [],
        withoutEvent: { totals: { drops: 0, items: 0 }, items: [] },
      },
      awarded: {
        totals: { awards: 0, spent: 0 },
        awards: [],
        members: [],
        packs: [],
        kps: [],
        withoutEvent: { totals: { awards: 0, spent: 0 }, members: [] },
      },
    }),
  });
  vi.mocked(api).mockImplementation(empty.implementation as typeof api);
  // Проверка ждётся внутри теста: без ожидания она переживает очистку и на
  // медленном раннере падает необработанным отказом после зелёных тестов.
  await rerenderEmpty();
});

function rerenderEmpty() {
  cleanup();
  render(<StatisticsLootTab query={QUERY} focus={null} options={OPTIONS} />);
  return screen.findByText('Нет данных за выбранный период', {}, { timeout: 3000 });
}

it('срез предмета сужает таблицу и обе выгрузки «Выпало» (#263)', async () => {
  const report = lootReportFixture();
  // Два предмета различимы: Клинок зари (75%) и Плащ тьмы (25%).
  const secondDrop = report.dropped.items[0]!.details[0]!;
  report.dropped.items.push({
    itemId: 'i2',
    itemName: 'Плащ тьмы',
    rarity: 'Эпический 1',
    slot: 'Плащ',
    isArchboss: true,
    count: 1,
    sharePct: 25,
    details: [{ ...secondDrop, id: 'drop2' }],
  });
  const mock = statisticsApiMock({ loot: report });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  render(
    <StatisticsLootTab
      query={QUERY}
      focus={{ kind: 'lootItem', itemId: 'i1', name: 'Клинок зари' }}
      options={OPTIONS}
    />,
  );
  // Таблица — только выбранный предмет, доля остаётся от всей выборки.
  await screen.findByRole('row', { name: /Детали выпадений: Клинок зари/ });
  expect(screen.queryByRole('row', { name: /Детали выпадений: Плащ тьмы/ })).toBeNull();
  // Обе выгрузки «Выпало» несут срез предмета: сервер сужает до него.
  const fetchMock = vi.fn().mockResolvedValue(
    new Response('a;b', {
      status: 200,
      headers: { 'Content-Disposition': 'attachment; filename=loot.csv' },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  fireEvent.click(screen.getByRole('button', { name: 'Скачать CSV: выпавшие предметы' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(fetchMock.mock.calls[0]![0]).toBe(
    '/api/statistics/loot/export.csv?from=2026-12-01&to=2026-12-31&itemId=i1&table=dropped',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Скачать CSV: факты выпадений' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(fetchMock.mock.calls[1]![0]).toBe(
    '/api/statistics/loot/export.csv?from=2026-12-01&to=2026-12-31&itemId=i1&table=dropped-details',
  );
});

it('таблицы лута листаются; срез предмета и его снятие открывают первую страницу (#389)', async () => {
  const base = lootReportFixture();
  const drops = Array.from({ length: 25 }, (_, index) => ({
    ...base.dropped.items[0]!.details[0]!,
    id: `drop-${index}`,
  }));
  const items = Array.from({ length: 25 }, (_, index) => ({
    ...base.dropped.items[0]!,
    itemId: `i${index}`,
    itemName: `Предмет ${index}`,
    details: drops,
  }));
  const awards = Array.from({ length: 25 }, (_, index) => ({
    ...base.awarded.awards[0]!,
    id: `aw-${index}`,
    nickname: `Получатель ${index}`,
  }));
  const receivers = Array.from({ length: 25 }, (_, index) => ({
    id: `r${index}`,
    nickname: `Итог ${index}`,
    totals: { awards: 1, spent: 150 },
  }));
  const storage = Array.from({ length: 25 }, (_, index) => ({
    id: `w${index}`,
    nickname: `Запасной ${index}`,
    totals: { awards: 1, spent: 150 },
  }));
  const mock = statisticsApiMock({
    loot: lootReportFixture({
      dropped: {
        totals: { drops: 25, items: 25 },
        items,
        withoutEvent: {
          totals: { drops: 25, items: 25 },
          items: Array.from({ length: 25 }, (_, index) => ({
            ...base.dropped.items[0]!,
            itemId: `s${index}`,
            itemName: `Хранилище ${index}`,
            count: 1,
            details: [],
          })),
        },
      },
      awarded: {
        totals: { awards: 25, spent: 3750 },
        awards,
        members: receivers,
        packs: base.awarded.packs,
        kps: base.awarded.kps,
        withoutEvent: { totals: { awards: 25, spent: 3750 }, members: storage },
      },
    }),
  });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  const view = (focus: Parameters<typeof StatisticsLootTab>[0]['focus']) => (
    <StatisticsLootTab query={QUERY} focus={focus} options={OPTIONS} />
  );
  const { rerender } = render(view(null));

  const itemsNav = await screen.findByRole('navigation', { name: 'Страницы: Выпавшие предметы' });
  expect(itemsNav.textContent).toContain('1–20 из 25 · Страница 1 из 2');
  expect(
    screen.getByRole('navigation', { name: 'Страницы: Выпало без ивента' }).textContent,
  ).toContain('1–20 из 25');
  fireEvent.click(within(itemsNav).getByRole('button', { name: 'Далее' }));
  expect(screen.getByText('Предмет 24')).toBeDefined();
  expect(screen.queryByText('Предмет 0')).toBeNull();

  // Срез предмета из обзора: таблица сужается до него и открывается первая страница;
  // снятие среза не возвращает оставленную вторую.
  rerender(view({ kind: 'lootItem', itemId: 'i0', name: 'Предмет 0' }));
  expect(await screen.findByText('Предмет 0')).toBeDefined();
  expect(screen.queryByText('Предмет 24')).toBeNull();
  expect(screen.queryByRole('navigation', { name: 'Страницы: Выпавшие предметы' })).toBeNull();
  rerender(view(null));
  expect(
    screen.getByRole('navigation', { name: 'Страницы: Выпавшие предметы' }).textContent,
  ).toContain('Страница 1 из 2');

  // Раскрытие предмета второй страницы: факты выпадений — страницами.
  fireEvent.click(
    within(screen.getByRole('navigation', { name: 'Страницы: Выпавшие предметы' })).getByRole(
      'button',
      { name: 'Далее' },
    ),
  );
  fireEvent.click(screen.getByRole('row', { name: 'Детали выпадений: Предмет 24' }));
  const factsNav = await screen.findByRole('navigation', { name: 'Страницы: Факты выпадений' });
  expect(factsNav.textContent).toContain('1–20 из 25 · Страница 1 из 2');
  fireEvent.click(within(factsNav).getByRole('button', { name: 'Далее' }));
  expect(factsNav.textContent).toContain('Страница 2 из 2');
  // На странице пять фактов — по ссылке «лот» на каждый.
  expect(screen.getAllByText('лот')).toHaveLength(5);

  // «Получено»: выдачи, итоги по получателям и выдачи без ивента листаются тоже.
  fireEvent.click(screen.getByRole('button', { name: 'Получено' }));
  const awardsNav = await screen.findByRole('navigation', { name: 'Страницы: Выдачи' });
  expect(awardsNav.textContent).toContain('1–20 из 25 · Страница 1 из 2');
  fireEvent.click(within(awardsNav).getByRole('button', { name: 'Далее' }));
  expect(screen.getByText('Получатель 24')).toBeDefined();
  expect(screen.queryByText('Получатель 0')).toBeNull();
  expect(
    screen.getByRole('navigation', { name: 'Страницы: Итоги полученного: игроки' }).textContent,
  ).toContain('1–20 из 25');
  expect(
    screen.getByRole('navigation', { name: 'Страницы: Получено без ивента' }).textContent,
  ).toContain('1–20 из 25');
  // Один пак в выборке — таблица итогов умещается без навигации.
  fireEvent.click(screen.getByRole('button', { name: 'Паки' }));
  expect(
    screen.queryByRole('navigation', { name: 'Страницы: Итоги полученного: паки' }),
  ).toBeNull();
});
