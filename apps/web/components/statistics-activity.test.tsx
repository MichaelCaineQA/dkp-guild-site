import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StatisticsActivityTab } from './statistics-activity';
import {
  activityReportFixture,
  activityTotalsFixture,
  statisticsApiMock,
} from './statistics-fixtures';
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

const EVENT_ROW = {
  scope: 'GUILD' as const,
  kpId: null,
  packId: null,
  scopeName: 'Гильдия',
  id: 'e1',
  name: 'Вечерний гильдбосс',
  eventTypeId: 't1',
  eventTypeName: 'Гильдбосс',
  mode: 'PVE' as const,
  status: 'FINISHED',
  startsAt: '2026-12-05T18:00:00.000Z',
  endsAt: '2026-12-05T20:00:00.000Z',
  dkpReward: 10,
  raidLeadId: 'm1',
  raidLeadName: 'Игрок Один',
  place: null,
  notes: null,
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

function renderTab(focus?: Parameters<typeof StatisticsActivityTab>[0]['focus']) {
  const mock = statisticsApiMock({ activity: activityReportFixture() });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  render(<StatisticsActivityTab query={QUERY} focus={focus ?? null} options={OPTIONS} />);
  return mock;
}

it('показывает таблицы типов и режимов с исходными серверными числами', async () => {
  renderTab();
  expect(await screen.findByText('Активность по типам ивентов')).toBeDefined();
  const typeRow = screen.getByRole('row', { name: 'Активность: Гильдбосс' });
  expect(typeRow.textContent).toContain('2');
  expect(typeRow.textContent).toContain('75%');
  expect(screen.getByRole('row', { name: /^PvE/ }).textContent).toContain('75%');
  // Пустой режим — нет знаменателя: «—», а не 0%.
  expect(screen.getByRole('row', { name: /^PvP/ }).textContent).toContain('—');
});

it('динамика и пик активности по московскому времени подписаны', async () => {
  renderTab();
  await screen.findByText('Динамика по неделям');
  expect(screen.getByRole('img', { name: 'Посещённые участия по неделям' })).toBeDefined();
  expect(screen.getByText('Пик активности')).toBeDefined();
  expect(screen.getByRole('img', { name: 'Пик активности по дням недели' })).toBeDefined();
  expect(screen.getByRole('img', { name: 'Пик активности по часам Москвы' })).toBeDefined();
  expect(screen.getByText(/московское время \(UTC\+3\)/)).toBeDefined();
  // Пик: пятница 18:00 из фикстуры.
  expect(screen.getByRole('img', { name: 'Пик активности по часам Москвы' }).textContent).toContain(
    '18',
  );
});

it('таблица игроков раскрывает участия с исторической командой', async () => {
  renderTab();
  const row = await screen.findByRole('row', { name: /Детали активности: Игрок Один/ });
  fireEvent.click(row);
  expect(screen.getAllByText('Гильдбосс').length).toBeGreaterThan(0);
  expect(screen.getAllByText('Пак Один · КП Альфа').length).toBeGreaterThan(0);
  // Ссылка в профиль сохраняет право целевого экрана проверять доступ.
  expect(screen.getByRole('link', { name: 'Игрок Один' }).getAttribute('href')).toBe(
    '/profiles/m1',
  );
});

it('дата одиночного ивента в полночь Москвы — один день, а не диапазон (#254)', async () => {
  // 2 января 00:00 МСК = 21:00 UTC предыдущих суток: таблица ивентов и детали участий.
  const midnight = '2026-01-01T21:00:00.000Z';
  vi.mocked(api).mockImplementation(
    statisticsApiMock({
      activity: activityReportFixture({
        events: [{ ...activityReportFixture().events[0]!, startsAt: midnight }],
        members: [
          {
            ...activityReportFixture().members[0]!,
            details: [{ ...activityReportFixture().members[0]!.details[0]!, startsAt: midnight }],
          },
        ],
      }),
    }).implementation as typeof api,
  );
  render(<StatisticsActivityTab query={QUERY} focus={null} options={OPTIONS} />);
  expect(await screen.findAllByRole('row', { name: /Ивент: Вечерний гильдбосс/ })).toBeDefined();
  expect(screen.getByRole('row', { name: /Ивент: Вечерний гильдбосс/ }).textContent).toContain(
    '2 янв',
  );
  expect(screen.queryByText(/1 янв/)).toBeNull();
  fireEvent.click(screen.getByRole('row', { name: /Детали активности: Игрок Один/ }));
  // Таблица ивентов и раскрытые детали участий — обе с одной датой «2 янв».
  expect(screen.getAllByText('2 янв', { exact: true }).length).toBe(2);
});

it('клик по ивенту открывает общую карточку ивента', async () => {
  const mock = statisticsApiMock({
    activity: activityReportFixture(),
  });
  vi.mocked(api).mockImplementation(((path: string) => {
    if (path === '/settings/game-time')
      return Promise.resolve({
        gameTimeAnchor: '2026-01-01T00:00:00.000Z',
        gameTimeDayMinutes: 90,
        gameTimeNightMinutes: 30,
      });
    if (path === '/events/e1') return Promise.resolve(EVENT_ROW);
    return mock.implementation(path);
  }) as typeof api);
  render(<StatisticsActivityTab query={QUERY} focus={null} options={OPTIONS} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Вечерний гильдбосс' }));
  await screen.findByText('Карточка ивента');
  expect(vi.mocked(api).mock.calls.some(([path]) => path === '/events/e1')).toBe(true);
});

it('срез типа фильтрует таблицы и скрывает недели/пик с пояснением', async () => {
  renderTab({ kind: 'activityType', eventTypeId: 't1', name: 'Гильдбосс' });
  await screen.findByText('Активность по типам ивентов');
  expect(screen.getByText(/Недели и пик активности считают всю выборку/)).toBeDefined();
  expect(screen.queryByRole('img', { name: 'Посещённые участия по неделям' })).toBeNull();
});

it('срез типа одинаково сужает таблицы, итоги строк и выгрузки (#263)', async () => {
  const guildBoss = activityTotalsFixture({ events: 1, counted: 2, visited: 1, checks: 2 });
  const siege = activityTotalsFixture({ events: 1, counted: 3, visited: 3, checks: 6 });
  const report = activityReportFixture({
    byType: [
      { eventTypeId: 't1', name: 'Гильдбосс', totals: guildBoss },
      { eventTypeId: 't2', name: 'Осада', totals: siege },
    ],
    members: [
      {
        id: 'm1',
        nickname: 'Игрок Один',
        totals: activityTotalsFixture({ events: 2, counted: 5, visited: 4, checks: 8 }),
        byType: [
          { eventTypeId: 't1', name: 'Гильдбосс', totals: guildBoss },
          { eventTypeId: 't2', name: 'Осада', totals: siege },
        ],
        details: [
          {
            eventId: 'e1',
            eventName: 'Вечерний гильдбосс',
            startsAt: '2026-12-05T18:00:00.000Z',
            eventTypeId: 't1',
            eventTypeName: 'Гильдбосс',
            mode: 'PVE',
            packId: 'p1',
            kpId: 'kp1',
            teamStatus: 'KNOWN',
            status: 'PRESENT',
            checks: 2,
            visited: true,
          },
          {
            eventId: 'e2',
            eventName: 'Ночная осада',
            startsAt: '2026-12-10T18:00:00.000Z',
            eventTypeId: 't2',
            eventTypeName: 'Осада',
            mode: 'PVE',
            packId: 'p1',
            kpId: 'kp1',
            teamStatus: 'KNOWN',
            status: 'PRESENT',
            checks: 2,
            visited: true,
          },
        ],
      },
      {
        id: 'm2',
        nickname: 'Игрок Два',
        totals: siege,
        byType: [{ eventTypeId: 't2', name: 'Осада', totals: siege }],
        details: [],
      },
    ],
    events: [
      activityReportFixture().events[0]!,
      {
        id: 'e2',
        name: 'Ночная осада',
        startsAt: '2026-12-10T18:00:00.000Z',
        eventTypeId: 't2',
        eventTypeName: 'Осада',
        mode: 'PVE',
        scope: 'GUILD',
        scopeName: 'Гильдия',
        invited: 3,
        counted: 3,
        visited: 3,
        checks: 6,
        attendance: 100,
        historyStatus: 'KNOWN',
      },
    ],
  });
  const mock = statisticsApiMock({ activity: report });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  render(
    <StatisticsActivityTab
      query={QUERY}
      focus={{ kind: 'activityType', eventTypeId: 't1', name: 'Гильдбосс' }}
      options={OPTIONS}
    />,
  );
  // Таблица типов — только выбранный тип.
  await screen.findByRole('row', { name: 'Активность: Гильдбосс' });
  expect(screen.queryByRole('row', { name: 'Активность: Осада' })).toBeNull();
  // Итоги строки игрока — участия выбранного типа (1), не всей выборки (4);
  // игроков без участий типа в таблице нет.
  const memberRow = screen.getByRole('row', { name: /Детали активности: Игрок Один/ });
  expect(memberRow.textContent).toContain('1');
  expect(memberRow.textContent).not.toContain('4');
  expect(screen.queryByRole('row', { name: /Детали активности: Игрок Два/ })).toBeNull();
  // Таблица ивентов и раскрытие — только выбранный тип.
  expect(screen.getByRole('row', { name: /Ивент: Вечерний гильдбосс/ })).toBeDefined();
  expect(screen.queryByRole('row', { name: /Ивент: Ночная осада/ })).toBeNull();
  fireEvent.click(memberRow);
  // Раскрытие — участия выбранного типа: ивент в таблице и в деталях, осады нет.
  expect(screen.getAllByText('Вечерний гильдбосс').length).toBe(2);
  expect(screen.queryByText('Ночная осада')).toBeNull();
  // Выгрузки срезанных таблиц несут тип ивента: тот же набор строк на сервере.
  const fetchMock = vi.fn().mockResolvedValue(
    new Response('a;b', {
      status: 200,
      headers: { 'Content-Disposition': 'attachment; filename=events.csv' },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  fireEvent.click(screen.getByRole('button', { name: 'Скачать CSV: ивенты активности' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(fetchMock.mock.calls[0]![0]).toBe(
    '/api/statistics/activity/export.csv?from=2026-12-01&to=2026-12-31&eventTypeId=t1&table=events',
  );
});

it('выгрузки активности без среза несут только общие фильтры (#263)', async () => {
  renderTab();
  await screen.findByText('Активность по типам ивентов');
  const fetchMock = vi.fn().mockResolvedValue(
    new Response('a;b', {
      status: 200,
      headers: { 'Content-Disposition': 'attachment; filename=events.csv' },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  fireEvent.click(screen.getByRole('button', { name: 'Скачать CSV: ивенты активности' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(fetchMock.mock.calls[0]![0]).toBe(
    '/api/statistics/activity/export.csv?from=2026-12-01&to=2026-12-31&table=events',
  );
});

it('ошибка отчёта отличима и повторяется', async () => {
  let failed = true;
  const mock = statisticsApiMock({
    activity: () => (failed ? Promise.reject(new Error('offline')) : activityReportFixture()),
  });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  render(<StatisticsActivityTab query={QUERY} focus={null} options={OPTIONS} />);
  await screen.findByRole('alert');
  failed = false;
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
  await screen.findByText('Активность по типам ивентов');
  await waitFor(() => expect(mock.paths('/statistics/activity').length).toBe(2));
});

it('ивенты листаются; срез типа и его снятие открывают первую страницу (#389)', async () => {
  const base = activityReportFixture().events[0]!;
  const events = Array.from({ length: 25 }, (_, index) => ({
    ...base,
    id: `e${index}`,
    name: `Ивент ${index}`,
    startsAt: new Date(Date.UTC(2026, 11, 1, 18, 0) + index * 3_600_000).toISOString(),
  }));
  const mock = statisticsApiMock({ activity: activityReportFixture({ events }) });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  const view = (focus: Parameters<typeof StatisticsActivityTab>[0]['focus']) => (
    <StatisticsActivityTab query={QUERY} focus={focus} options={OPTIONS} />
  );
  const { rerender } = render(view(null));

  const nav = await screen.findByRole('navigation', { name: 'Страницы: Ивенты' });
  expect(nav.textContent).toContain('1–20 из 25 · Страница 1 из 2');
  fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
  expect(nav.textContent).toContain('Страница 2 из 2');
  expect(screen.getByText('Ивент 24')).toBeDefined();
  expect(screen.queryByText('Ивент 0')).toBeNull();

  // Срез типа — та же таблица с первой страницы; снятие среза — тоже первая.
  rerender(view({ kind: 'activityType', eventTypeId: 't1', name: 'Гильдбосс' }));
  expect(await screen.findByText('Ивент 0')).toBeDefined();
  expect(screen.getByRole('navigation', { name: 'Страницы: Ивенты' }).textContent).toContain(
    'Страница 1 из 2',
  );
  fireEvent.click(
    within(screen.getByRole('navigation', { name: 'Страницы: Ивенты' })).getByRole('button', {
      name: 'Далее',
    }),
  );
  rerender(view(null));
  expect(screen.getByText('Ивент 0')).toBeDefined();
  expect(screen.getByRole('navigation', { name: 'Страницы: Ивенты' }).textContent).toContain(
    'Страница 1 из 2',
  );
});

it('игроки и участия игрока листаются; выгрузка остаётся полной (#389)', async () => {
  const base = activityReportFixture();
  const details = Array.from({ length: 25 }, (_, index) => ({
    ...base.members[0]!.details[0]!,
    eventId: `e${index}`,
    eventName: `Рейд ${index}`,
  }));
  const members = Array.from({ length: 25 }, (_, index) => ({
    ...base.members[0]!,
    id: `m${index}`,
    nickname: `Игрок ${index}`,
    details,
  }));
  const mock = statisticsApiMock({ activity: activityReportFixture({ members }) });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  render(<StatisticsActivityTab query={QUERY} focus={null} options={OPTIONS} />);

  const nav = await screen.findByRole('navigation', { name: 'Страницы: Игроки' });
  expect(nav.textContent).toContain('1–20 из 25 · Страница 1 из 2');
  fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
  fireEvent.click(screen.getByRole('row', { name: 'Детали активности: Игрок 24' }));

  // Раскрытая строка второй страницы: её участия считаются все, показаны страницами.
  const detailsNav = await screen.findByRole('navigation', {
    name: 'Страницы: Участия: Игрок 24',
  });
  expect(detailsNav.textContent).toContain('1–20 из 25 · Страница 1 из 2');
  fireEvent.click(within(detailsNav).getByRole('button', { name: 'Далее' }));
  expect(detailsNav.textContent).toContain('Страница 2 из 2');
  expect(screen.getByText('Рейд 24')).toBeDefined();
  expect(screen.queryByText('Рейд 4')).toBeNull();

  // Выгрузка участий — вся выборка периода и фильтров, без параметров страницы.
  const fetchMock = vi.fn().mockResolvedValue(
    new Response('a;b', {
      status: 200,
      headers: { 'Content-Disposition': 'attachment; filename=details.csv' },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  fireEvent.click(screen.getByRole('button', { name: 'Скачать CSV: участия игроков' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(fetchMock.mock.calls[0]![0]).toBe(
    '/api/statistics/activity/export.csv?from=2026-12-01&to=2026-12-31&table=member-details',
  );
  vi.unstubAllGlobals();
});
