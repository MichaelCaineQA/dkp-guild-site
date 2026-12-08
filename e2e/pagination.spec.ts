import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

/**
 * Постраничные списки (#389) в настоящем браузере: данные создаются через API,
 * страницы открываются общей навигацией, смена фильтра открывает первую, а
 * отмена на последней оставляет пользователя на ней. На телефоне навигация
 * умещается в ширину экрана и работает касанием.
 */

/** Уникальные имена на прогон: завершённые сущности удалить нельзя. */
const prefix = `Страницы ${Date.now().toString(36)}`;

async function login(page: Page, username: string) {
  expect(
    (await page.context().request.post('/api/auth/test-login', { data: { username } })).ok(),
  ).toBe(true);
  return (
    (await (await page.context().request.get('/api/auth/me')).json()).user as {
      memberId: string;
    }
  ).memberId;
}

/** Данные для страниц: 52 предмета, 22 лота и 22 ивента завтра — по часу, без наложений. */
async function createLotsAndEvents(request: APIRequestContext, leaderId: string) {
  const item = await request.post('/api/items', {
    data: { name: `${prefix} лот`, targetRoles: ['ALL'], defaultStartPrice: 1 },
  });
  expect(item.ok()).toBe(true);
  const itemId = (await item.json()).id as string;
  for (let index = 0; index < 51; index += 1) {
    const response = await request.post('/api/items', {
      data: {
        name: `${prefix} предмет ${String(index).padStart(2, '0')}`,
        targetRoles: ['ALL'],
        defaultStartPrice: 1,
      },
    });
    expect(response.ok(), `предмет ${index} создан`).toBe(true);
  }
  const lotIds: string[] = [];
  for (let index = 0; index < 22; index += 1) {
    const response = await request.post('/api/auctions', {
      data: {
        itemId,
        startPrice: 1,
        step: 1,
        timerKind: 'OPENING',
        durationValue: 2,
        durationUnit: 'DAYS',
        antiSnipeSec: 0,
      },
    });
    expect(response.ok(), `лот ${index} создан`).toBe(true);
    lotIds.push((await response.json()).id as string);
  }
  const eventTypeId = (
    (await (await request.get('/api/event-types')).json()) as Array<{
      id: string;
    }>
  )[0]!.id;
  const tomorrow = new Date();
  tomorrow.setHours(0, 0, 0, 0);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const eventIds: string[] = [];
  for (let index = 0; index < 22; index += 1) {
    const startsAt = new Date(tomorrow.getTime() + index * 3_600_000);
    const response = await request.post('/api/events', {
      data: {
        name: `${prefix} ивент ${String(index).padStart(2, '0')}`,
        eventTypeId,
        mode: 'PVE',
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 1_800_000).toISOString(),
        raidLeadId: leaderId,
        dkpReward: 10,
      },
    });
    expect(response.ok(), `ивент ${index} создан`).toBe(true);
    eventIds.push((await response.json()).id as string);
  }
  return { lotIds, eventIds, eventDay: tomorrow };
}

/** Строка навигации «N–M из Total · Страница A из B». */
const range = (nav: Locator) => nav.getByText(/из \d+ · Страница \d+ из \d+/);

interface Range {
  from: number;
  to: number;
  total: number;
  page: number;
  pages: number;
}

/** Числа строки навигации: записи других прогонов в базе не ломают проверки. */
async function readRange(nav: Locator): Promise<Range> {
  const text = await range(nav).innerText();
  const match = /^(\d+)–(\d+) из (\d+) · Страница (\d+) из (\d+)$/.exec(text);
  expect(match, `строка навигации: «${text}»`).not.toBeNull();
  const [from, to, total, page, pages] = match!.slice(1).map(Number);
  return { from: from!, to: to!, total: total!, page: page!, pages: pages! };
}

/** Ждёт нужную страницу (навигация сменяется после ответа сервера) и возвращает числа. */
async function pageShown(nav: Locator, page: number): Promise<Range> {
  await expect(range(nav)).toContainText(`· Страница ${page} из `);
  return readRange(nav);
}

/** Кнопки навигации умещаются в ширину окна; страница не прокручивается вбок. */
async function expectFitsViewport(page: Page, nav: Locator) {
  const width = page.viewportSize()!.width;
  const boxes = await nav
    .getByRole('button')
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
  expect(boxes.length).toBe(2);
  for (const box of boxes) {
    expect(box.left, 'кнопка начинается в пределах экрана').toBeGreaterThanOrEqual(0);
    expect(box.right, 'кнопка заканчивается в пределах экрана').toBeLessThanOrEqual(width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

/** Снимок для PR: конец списка с навигацией страниц (CAPTURE_SCREENSHOTS=1). */
async function shot(page: Page, nav: Locator, name: string) {
  if (!process.env.CAPTURE_SCREENSHOTS) return;
  await nav.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `docs/screenshots/${name}.png` });
}

test('длинные списки листаются общей навигацией; смена фильтра открывает первую страницу', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const baseURL = 'http://localhost:3090';
  const leader = await browser.newContext({ baseURL });
  const member = await browser.newContext({ baseURL });
  const phone = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: 'dark',
  });
  let lotIds: string[] = [];
  let eventIds: string[] = [];
  const absenceIds: string[] = [];
  try {
    const leaderPage = await leader.newPage();
    const leaderId = await login(leaderPage, 'test-leader');
    const fixtures = await createLotsAndEvents(leader.request, leaderId);
    ({ lotIds, eventIds } = fixtures);

    const page = await member.newPage();
    const memberId = await login(page, 'test-member');
    const mobile = await phone.newPage();
    await login(mobile, 'test-member');
    // Свои отсутствия: 22 заявки на разные дни вперёд.
    for (let index = 0; index < 22; index += 1) {
      const from = new Date(Date.now() + (10 + index) * 86_400_000);
      const response = await member.request.post('/api/absences', {
        data: {
          dateFrom: from.toISOString(),
          dateTo: new Date(from.getTime() + 3_600_000).toISOString(),
          allDay: false,
          reason: `${prefix} отсутствие ${String(index).padStart(2, '0')}`,
        },
      });
      expect(response.ok(), `отсутствие ${index} подано`).toBe(true);
      absenceIds.push((await response.json()).id as string);
    }

    // Аукцион: лоты листаются, границы недоступны, смена вкладки — первая страница.
    await page.goto('/auction');
    const sections = page.getByRole('tablist', { name: 'Разделы аукциона' });
    const lots = page.getByRole('tabpanel', { name: 'Лоты', exact: true });
    const lotStatuses = lots.getByRole('tablist', { name: 'Состояния лотов' });
    const lotsNav = lots.getByRole('navigation', { name: 'Страницы: Лоты' });
    const lotsFirst = await pageShown(lotsNav, 1);
    expect(lotsFirst).toMatchObject({ from: 1, to: 20 });
    expect(lotsFirst.pages).toBeGreaterThanOrEqual(2);
    await expect(lotsNav.getByRole('button', { name: 'Назад' })).toBeDisabled();
    await expectFitsViewport(page, lotsNav);
    await lotsNav.getByRole('button', { name: 'Далее' }).click();
    expect(await pageShown(lotsNav, 2)).toMatchObject({ from: 21, pages: lotsFirst.pages });
    // После смены страницы фокус возвращается к началу списка.
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('auction-lots');
    await shot(page, lotsNav, 'pagination-lots-desktop');
    await lotStatuses.getByRole('tab', { name: 'Завершённые' }).click();
    await lotStatuses.getByRole('tab', { name: 'Открытые' }).click();
    expect(await pageShown(lotsNav, 1)).toMatchObject({ from: 1, pages: lotsFirst.pages });

    // Справочник предметов: 50 на странице; поиск открывает первую и сужает выдачу.
    await sections.getByRole('tab', { name: 'Справочник предметов' }).click();
    const catalog = page.getByRole('tabpanel', { name: 'Справочник предметов', exact: true });
    const catalogNav = catalog.getByRole('navigation', { name: 'Страницы: Предметы справочника' });
    expect(await pageShown(catalogNav, 1)).toMatchObject({ from: 1, to: 50 });
    await catalogNav.getByRole('button', { name: 'Далее' }).click();
    expect(await pageShown(catalogNav, 2)).toMatchObject({ from: 51 });
    await catalog
      .getByRole('searchbox', { name: 'Поиск по названию' })
      .fill(`${prefix} предмет 07`);
    await expect(
      catalog.getByRole('cell', { name: `${prefix} предмет 07`, exact: true }),
    ).toBeVisible();
    await expect(catalogNav).toHaveCount(0);

    // Отсутствия: отмена на последней странице оставляет на ней.
    await page.goto('/absences');
    const mine = page.locator('#absences-mine');
    const mineCancel = mine.getByRole('button', { name: 'Отменить', exact: true });
    const mineNav = mine.getByRole('navigation', { name: 'Страницы: Мои заявки' });
    expect(await pageShown(mineNav, 1)).toMatchObject({ from: 1, to: 20, total: 22, pages: 2 });
    await expect(mineCancel).toHaveCount(20);
    await mineNav.getByRole('button', { name: 'Далее' }).click();
    expect(await pageShown(mineNav, 2)).toEqual({ from: 21, to: 22, total: 22, page: 2, pages: 2 });
    await expect(mineCancel).toHaveCount(2);
    await mineCancel.first().click();
    await expect(mineCancel).toHaveCount(1);
    expect(await pageShown(mineNav, 2)).toEqual({
      from: 21,
      to: 21,
      total: 21,
      page: 2,
      pages: 2,
    });
    await shot(page, mineNav, 'pagination-absences-desktop');

    // Расписание: неделя листается, возврат к ней — первая страница.
    // Текущая неделя браузера должна содержать созданные события и на границе недели.
    await page.clock.setFixedTime(fixtures.eventDay);
    const [weekResponse] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === '/api/schedule/week'),
      page.goto('/schedule'),
    ]);
    expect(weekResponse.ok(), weekResponse.url()).toBe(true);
    const weekEvents = (await weekResponse.json()) as Array<{ id: string }>;
    expect(
      weekEvents.map(({ id }) => id),
      `${weekResponse.url()} вернул ${weekEvents.length} событий`,
    ).toEqual(expect.arrayContaining(eventIds));
    const week = page.getByRole('navigation', { name: 'Страницы: События недели' });
    const nextWeek = page.getByRole('button', { name: 'Следующая неделя' });
    const weekFirst = await pageShown(week, 1);
    expect(weekFirst).toMatchObject({ from: 1, to: 20 });
    expect(weekFirst.total).toBeGreaterThanOrEqual(22);
    await week.getByRole('button', { name: 'Далее' }).click();
    expect(await pageShown(week, 2)).toMatchObject({ from: 21, pages: weekFirst.pages });
    await page.getByRole('button', { name: 'Предыдущая неделя' }).click();
    await nextWeek.click();
    expect(await pageShown(week, 1)).toMatchObject({ from: 1, pages: weekFirst.pages });

    // На телефоне та же навигация умещается в экран и работает касанием.
    await mobile.goto('/absences');
    const mobileNav = mobile
      .locator('#absences-mine')
      .getByRole('navigation', { name: 'Страницы: Мои заявки' });
    expect(await pageShown(mobileNav, 1)).toMatchObject({ from: 1, to: 20, total: 21, pages: 2 });
    await mobileNav.scrollIntoViewIfNeeded();
    await expect(mobileNav).toBeInViewport();
    await expectFitsViewport(mobile, mobileNav);
    await shot(mobile, mobileNav, 'pagination-absences-mobile');
    await mobileNav.getByRole('button', { name: 'Далее' }).tap();
    expect(await pageShown(mobileNav, 2)).toEqual({
      from: 21,
      to: 21,
      total: 21,
      page: 2,
      pages: 2,
    });
    await mobile.clock.setFixedTime(fixtures.eventDay);
    await mobile.goto('/schedule');
    await mobile.getByRole('button', { name: 'Календарь', exact: true }).tap();
    const month = mobile.getByRole('navigation', { name: 'Страницы: События месяца' });
    const monthFirst = await pageShown(month, 1);
    expect(monthFirst).toMatchObject({ from: 1, to: 20 });
    expect(monthFirst.total).toBeGreaterThanOrEqual(22);
    await month.scrollIntoViewIfNeeded();
    await expectFitsViewport(mobile, month);
    await shot(mobile, month, 'pagination-schedule-month-mobile');
    await month.getByRole('button', { name: 'Далее' }).tap();
    expect(await pageShown(month, 2)).toMatchObject({ from: 21, pages: monthFirst.pages });

    // Аудит и журнал ДКП — навигация та же; фильтр журнала читается из адреса.
    await leaderPage.goto('/audit');
    const audit = leaderPage.getByRole('navigation', { name: 'Страницы: Аудит-лог' });
    const auditFirst = await pageShown(audit, 1);
    expect(auditFirst).toMatchObject({ from: 1, to: 50 });
    expect(auditFirst.pages).toBeGreaterThanOrEqual(2);
    await audit.getByRole('button', { name: 'Далее' }).click();
    expect(await pageShown(audit, 2)).toMatchObject({ from: 51, pages: auditFirst.pages });
    await shot(leaderPage, audit, 'pagination-audit-desktop');
    await leaderPage.goto(`/dkp?memberId=${memberId}`);
    await expect(leaderPage.getByRole('combobox', { name: 'Игрок:' })).toHaveValue(memberId);
    await expect(
      leaderPage.getByRole('navigation', { name: 'Страницы: Операции ДКП' }),
    ).toBeVisible();
  } finally {
    // Убираем за собой: лоты и отсутствия отменяются, ивенты будущего удаляются.
    for (const lotId of lotIds) {
      await leader.request.post(`/api/auctions/${lotId}/cancel`, {
        data: { comment: 'Завершение проверки страниц' },
      });
    }
    for (const eventId of eventIds) await leader.request.delete(`/api/events/${eventId}`);
    for (const absenceId of absenceIds) await member.request.delete(`/api/absences/${absenceId}`);
  }
});
