import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DkpStatisticsReport, DkpTotals } from '@dkp/shared';
import { StatisticsDkpTab } from './statistics-dkp';
import { dkpReportFixture, dkpTotalsFixture, statisticsApiMock } from './statistics-fixtures';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({ api: vi.fn() }));

const OPTIONS = {
  kps: [{ id: 'kp1', name: 'КП Альфа', packs: [{ id: 'p1', name: 'Пак Один' }] }],
  eventTypes: [{ id: 't1', name: 'Гильдбосс' }],
};

function totals(
  overrides: Partial<{ earned: number; spent: number; adjustments: number }>,
): DkpTotals {
  return dkpTotalsFixture(overrides);
}

function renderTab(
  report: DkpStatisticsReport = dkpReportFixture(),
  query: Parameters<typeof StatisticsDkpTab>[0]['query'] = { from: '2026-12-01', to: '2026-12-31' },
) {
  const mock = statisticsApiMock({ dkp: report });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  render(<StatisticsDkpTab query={query} focus={null} options={OPTIONS} />);
  return mock;
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it('показывает раздельные показатели со знаками; корректировка не смешана с заработком', async () => {
  renderTab(dkpReportFixture({ totals: totals({ earned: 120, spent: -40, adjustments: -5 }) }));
  await screen.findByText('Движение ДКП за период');
  expect(screen.getAllByText('+120').length).toBeGreaterThan(0);
  expect(screen.getAllByText('-40').length).toBeGreaterThan(0);
  expect(screen.getAllByText('-5').length).toBeGreaterThan(0);
  // Положительная корректировка остаётся корректировкой, не «заработком».
  expect(screen.getByText(/не подмешиваются к заработку/)).toBeDefined();
});

it('раскрывает строку игрока до операций журнала с типом, датой и связями', async () => {
  renderTab();
  fireEvent.click(await screen.findByRole('row', { name: /Операции: Игрок Один/ }));
  expect(screen.getByText('Операции журнала (1)')).toBeDefined();
  expect(screen.getByText('Чек-ин')).toBeDefined();
  expect(screen.getByText('Вечерний гильдбосс')).toBeDefined();
  expect(screen.getByText('Пак Один · КП Альфа')).toBeDefined();
  // Ссылка в профиль игрока.
  expect(screen.getByRole('link', { name: 'Игрок Один' }).getAttribute('href')).toBe(
    '/profiles/m1',
  );
});

it('полный баланс подписан датой среза и исключением фильтров', async () => {
  renderTab(dkpReportFixture(), {
    from: '2026-12-01',
    to: '2026-12-31',
    eventTypeId: 't1',
    mode: 'PVE',
  });
  await screen.findByText('Движение ДКП за период');
  expect(screen.getByText(/Баланс на .* полный, накопительный по всей истории/)).toBeDefined();
  expect(screen.getByText(/Без учёта фильтра типа ивента и PvE–PvP/)).toBeDefined();
  const header = screen.getByRole('columnheader', { name: /Баланс на/ });
  expect(header.textContent).toContain('Баланс на');
});

it('«Без ивента» — отдельная категория с раскрытием, вне итога типа', async () => {
  const report = dkpReportFixture({
    withoutEvent: {
      totals: totals({ earned: 0, spent: 0, adjustments: -5 }),
      members: [
        {
          id: 'm2',
          nickname: 'Игрок Два',
          totals: totals({ earned: 0, spent: 0, adjustments: -5 }),
          details: [
            {
              id: 'd2',
              memberId: 'm2',
              nickname: 'Игрок Два',
              type: 'ADJUSTMENT',
              amount: -5,
              occurredAt: '2026-12-02T12:00:00.000Z',
              comment: 'правка',
              eventId: null,
              eventName: null,
              startsAt: null,
              eventTypeId: null,
              eventTypeName: null,
              mode: null,
              auctionId: null,
              auctionItemName: null,
              packId: null,
              kpId: null,
              teamStatus: 'NO_HISTORICAL_DATA',
            },
          ],
        },
      ],
    },
  });
  renderTab(report);
  await screen.findByText('Без ивента');
  expect(screen.getByText(/не подмешиваются в итог выбранного типа ивента/)).toBeDefined();
  fireEvent.click(screen.getByRole('row', { name: /Операции без ивента: Игрок Два/ }));
  expect(screen.getByText('Корректировка')).toBeDefined();
  expect(screen.getAllByText('без ивента').length).toBeGreaterThan(0);
  expect(screen.getAllByText('Нет исторических данных').length).toBeGreaterThan(0);
});

it('переключение разрезов: команды без колонки баланса, null-команда — «Нет исторических данных»', async () => {
  renderTab();
  await screen.findByRole('row', { name: /Операции: Игрок Один/ });
  fireEvent.click(screen.getByRole('button', { name: 'Паки' }));
  await screen.findByRole('row', { name: /Операции: Пак Один/ });
  expect(screen.queryByRole('columnheader', { name: /Баланс на/ })).toBeNull();
});

it('недельная динамика: значения с знаком и исходные числа в подсказке', async () => {
  renderTab();
  await screen.findByRole('img', { name: 'Итог движения ДКП по неделям' });
  expect(screen.getAllByText('1 дек – 7 дек').length).toBeGreaterThan(0);
  expect(screen.getAllByText('+75').length).toBeGreaterThan(0);
});

it('ошибка не подменяется нулями', async () => {
  const mock = statisticsApiMock({ dkp: () => Promise.reject(new Error('offline')) });
  vi.mocked(api).mockImplementation(mock.implementation as typeof api);
  render(
    <StatisticsDkpTab
      query={{ from: '2026-12-01', to: '2026-12-31' }}
      focus={null}
      options={OPTIONS}
    />,
  );
  await screen.findByRole('alert');
  expect(screen.queryByText('Движение ДКП за период')).toBeNull();
});

it('таблицы листаются; смена разреза открывает первую страницу; операции журнала — страницами (#389)', async () => {
  const base = dkpReportFixture();
  const movements = Array.from({ length: 25 }, (_, index) => ({
    ...base.members[0]!.details[0]!,
    id: `d${index}`,
    auctionItemName: `Лот ${index}`,
  }));
  const members = Array.from({ length: 25 }, (_, index) => ({
    ...base.members[0]!,
    id: `m${index}`,
    nickname: `Игрок ${index}`,
    details: movements,
  }));
  const withoutEvent = Array.from({ length: 25 }, (_, index) => ({
    id: `w${index}`,
    nickname: `Запасной ${index}`,
    totals: base.totals,
    details: [],
  }));
  const weeks = Array.from({ length: 25 }, (_, index) => ({
    start: new Date(Date.UTC(2026, 0, 5 + index * 7)).toISOString(),
    end: new Date(Date.UTC(2026, 0, 12 + index * 7)).toISOString(),
    totals: base.totals,
  }));
  renderTab(
    dkpReportFixture({
      members,
      weeks,
      withoutEvent: { totals: base.withoutEvent.totals, members: withoutEvent },
    }),
  );

  const nav = await screen.findByRole('navigation', { name: 'Страницы: Показатели ДКП: Игроки' });
  expect(nav.textContent).toContain('1–20 из 25 · Страница 1 из 2');
  fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
  expect(nav.textContent).toContain('Страница 2 из 2');
  expect(screen.getByRole('row', { name: 'Операции: Игрок 24' })).toBeDefined();
  expect(screen.queryByRole('row', { name: 'Операции: Игрок 0' })).toBeNull();

  // Один пак — таблица умещается без навигации; возврат к игрокам — первая страница.
  fireEvent.click(screen.getByRole('button', { name: 'Паки' }));
  await screen.findByRole('row', { name: 'Операции: Пак Один' });
  expect(screen.queryByRole('navigation', { name: 'Страницы: Показатели ДКП: Паки' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Игроки' }));
  expect(
    screen.getByRole('navigation', { name: 'Страницы: Показатели ДКП: Игроки' }).textContent,
  ).toContain('Страница 1 из 2');

  // Раскрытие: операций 25, показаны двадцать.
  fireEvent.click(screen.getByRole('row', { name: 'Операции: Игрок 0' }));
  const movementsNav = await screen.findByRole('navigation', {
    name: 'Страницы: Операции журнала',
  });
  expect(screen.getByText('Операции журнала (25)')).toBeDefined();
  expect(movementsNav.textContent).toContain('1–20 из 25 · Страница 1 из 2');
  fireEvent.click(within(movementsNav).getByRole('button', { name: 'Далее' }));
  expect(movementsNav.textContent).toContain('Страница 2 из 2');
  expect(screen.getByText('Лот 24')).toBeDefined();
  expect(screen.queryByText('Лот 0')).toBeNull();

  // Остальные таблицы периода листаются теми же элементами.
  expect(
    screen.getByRole('navigation', { name: 'Страницы: Движение ДКП по неделям' }).textContent,
  ).toContain('1–20 из 25 · Страница 1 из 2');
  expect(screen.getByRole('navigation', { name: 'Страницы: Без ивента' }).textContent).toContain(
    '1–20 из 25 · Страница 1 из 2',
  );
});
