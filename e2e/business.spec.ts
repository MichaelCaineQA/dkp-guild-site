import { createHash, randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';

/** Детерминированный по игроку UUID начисления: повторный прогон на той же базе не удваивает ДКП. */
const grantRequestId = (memberId: string) => {
  const hex = createHash('sha256')
    .update(`e2e-388:${memberId}`)
    .digest('hex')
    .slice(0, 32)
    .split('');
  hex[12] = '4'; // версия
  hex[16] = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16); // вариант RFC 4122
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/**
 * Все строки постраничного списка API (limit/offset): сервер отдаёт страницу,
 * а проверке итога нужны все записи независимо от их числа.
 */
async function listAll<T>(request: APIRequestContext, path: string): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 100) {
    const response = await request.get(
      `${path}${path.includes('?') ? '&' : '?'}limit=100&offset=${offset}`,
    );
    const page = (await response.json()) as { entries: T[]; total: number };
    rows.push(...page.entries);
    if (page.entries.length === 0 || rows.length >= page.total) return rows;
  }
}

test(
  'участник входит, открывает расписание и свой профиль; чужой GS закрыт',
  { tag: '@mobile' },
  async ({ page, context, isMobile }) => {
    if (isMobile) {
      await page.goto('/');
      await page.getByRole('button', { name: 'Вход для администратора' }).tap();
      const dialog = page.getByRole('dialog', { name: 'Вход для Админа' });
      const login = dialog.getByLabel('Логин администратора');
      await login.fill('smoke-test');
      await expect(login).toHaveCSS('font-size', '16px');
      await expect(dialog.getByLabel('Пароль')).toBeVisible();
      await dialog.getByRole('button', { name: 'Закрыть окно' }).tap();
    }
    const login = await context.request.post('/api/auth/test-login', {
      data: { username: 'test-member' },
    });
    expect(login.ok()).toBe(true);
    const { user: me } = await (await context.request.get('/api/auth/me')).json();
    expect(me.memberId).toBeTruthy();
    if (isMobile) {
      await page.reload();
      await page.getByRole('button', { name: 'Открыть меню' }).tap();
      await page.getByRole('link', { name: 'Расписание' }).tap();
    } else {
      await page.goto('/schedule');
    }
    await expect(page.getByRole('heading', { name: 'Расписание' })).toBeVisible();
    await page.getByRole('button', { name: 'Календарь', exact: true }).click();
    // Рядовой участник может создать добровольный ивент (#354): кнопка видна,
    // но в форме доступен только добровольный режим участия.
    await page.getByRole('button', { name: 'Создать ивент' }).click();
    const createDialog = page.getByRole('dialog', { name: 'Создать ивент' });
    await expect(createDialog.getByLabel('Режим участия')).toBeVisible();
    await expect(createDialog.getByRole('option', { name: 'Добровольный' })).toHaveCount(1);
    await expect(createDialog.getByRole('option', { name: 'Обязательный' })).toHaveCount(0);
    await createDialog.getByRole('button', { name: 'Закрыть окно' }).click();
    await page.goto(`/profiles/${me.memberId}`);
    await expect(page.getByRole('heading', { name: /Профиль:/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Обновить GS' })).toBeVisible();
    if (process.env.CAPTURE_SCREENSHOTS && !isMobile) {
      await page.screenshot({ path: 'docs/screenshots/audit-gs-desktop.png', fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: 'docs/screenshots/audit-gs-mobile.png', fullPage: true });
    }
    const roster = await (await context.request.get('/api/members')).json();
    const other = roster.find((row: { id: string }) => row.id !== me.memberId);
    expect(other).toBeTruthy();
    const profile = await (await context.request.get(`/api/profiles/${other.id}`)).json();
    expect(profile.gearScore).toBeUndefined();
    expect(
      (await context.request.post(`/api/profiles/${other.id}/gear-score`, { data: {} })).status(),
    ).toBe(403);
  },
);

test('офицер создаёт ивент, игрок видит приглашение и может отказаться', async ({ browser }) => {
  const officer = await browser.newContext({ baseURL: 'http://localhost:3090' });
  const member = await browser.newContext({
    baseURL: 'http://localhost:3090',
    viewport: { width: 390, height: 844 },
  });
  let eventId: string | undefined;
  try {
    await officer.request.post('/api/auth/test-login', { data: { username: 'test-officer' } });
    const { user: me } = await (await officer.request.get('/api/auth/me')).json();
    const types = await (await officer.request.get('/api/event-types')).json();
    const startsAt = new Date(Date.now() + 3600000).toISOString();
    const created = await officer.request.post('/api/events', {
      data: {
        name: 'Браузерная проверка',
        eventTypeId: types[0].id,
        mode: 'PVE',
        startsAt,
        endsAt: new Date(Date.now() + 90000000).toISOString(),
        raidLeadId: me.memberId,
        dkpReward: 10,
      },
    });
    expect(created.ok()).toBe(true);
    eventId = (await created.json()).id;
    await member.request.post('/api/auth/test-login', { data: { username: 'test-member' } });
    await member.request.get('/api/auth/me');
    const page = await member.newPage();
    await page.goto('/schedule');
    await expect(page.getByRole('button', { name: /Браузерная проверка/ }).first()).toBeVisible();
    await page
      .getByRole('button', { name: /Браузерная проверка/ })
      .first()
      .click();
    await expect(page.getByRole('button', { name: 'Не приду', exact: true }).first()).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page
      .getByRole('dialog', { name: 'Браузерная проверка', exact: true })
      .getByRole('button', { name: 'Закрыть окно' })
      .click();
    await page.getByRole('button', { name: 'Календарь', exact: true }).click();
    await expect(page.getByLabel('События месяца')).toContainText('Браузерная проверка');
    if (process.env.CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: 'docs/screenshots/audit-calendar-mobile.png', fullPage: true });
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.screenshot({
        path: 'docs/screenshots/audit-calendar-desktop.png',
        fullPage: true,
      });
    }
  } finally {
    if (eventId) expect((await officer.request.delete(`/api/events/${eventId}`)).ok()).toBe(true);
    await officer.close();
    await member.close();
  }
});

test('организатор создаёт, редактирует и отменяет бессрочную серию', async ({ context, page }) => {
  test.setTimeout(60_000);
  const login = await context.request.post('/api/auth/test-login', {
    data: { username: 'test-officer' },
  });
  expect(login.ok()).toBe(true);
  const { user } = await (await context.request.get('/api/auth/me')).json();
  const [type] = await (await context.request.get('/api/event-types')).json();
  const name = `Серия ${Date.now()}`;
  const start = new Date();
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  start.setHours(21, 0, 0, 0);
  const localStart = new Date(+start - start.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
  let eventId: string | undefined;
  let seriesId: string | undefined;
  try {
    await page.goto('/schedule');
    await page.getByRole('button', { name: 'Создать ивент' }).click();
    const form = page.getByRole('dialog', { name: 'Создать ивент' });
    await form.getByLabel('Название').fill(name);
    await form.getByLabel('Тип ивента').selectOption(type.id);
    await form.getByLabel('Начало', { exact: true }).fill(localStart);
    await form.getByLabel('Плата ДКП').fill('10');
    await form.getByLabel('Рейд-лид').selectOption(user.memberId);
    await form.getByLabel('Повторять').selectOption('DAILY');
    await form.getByRole('checkbox', { name: 'Без даты окончания' }).check();
    if (process.env.CAPTURE_SCREENSHOTS) {
      await form.getByLabel('Повторять').scrollIntoViewIfNeeded();
      await page.screenshot({ path: 'docs/screenshots/event-recurrence-create-desktop.png' });
      await page.setViewportSize({ width: 390, height: 844 });
      await form.getByRole('button', { name: 'Принять' }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: 'docs/screenshots/event-recurrence-create-mobile.png' });
    }

    const created = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/events/series') && response.request().method() === 'POST',
    );
    await form.getByRole('button', { name: 'Принять' }).click();
    const response = await created;
    expect(response.ok()).toBe(true);
    seriesId = (await response.json()).seriesId;
    const readSeries = async () => {
      const rows = (await (await context.request.get('/api/events')).json()) as Array<{
        id: string;
        seriesId: string;
        name: string;
        status: string;
      }>;
      return rows.filter((event) => event.seriesId === seriesId);
    };
    const [first, second] = await readSeries();
    eventId = first!.id;
    const selectFirst = () =>
      page
        .getByRole('button', { name: new RegExp(name) })
        .first()
        .click();
    await selectFirst();
    await page.getByRole('button', { name: 'Изменить ивент' }).click();
    const edit = page.getByRole('dialog', { name: 'Изменить ивент' });
    await edit.getByLabel('Название').fill(`${name} (один)`);
    await edit.getByRole('button', { name: 'Сохранить' }).click();
    await expect(edit).toBeHidden();
    expect((await readSeries()).slice(0, 2).map((event) => event.name)).toEqual([
      `${name} (один)`,
      name,
    ]);

    await page
      .getByRole('button', { name: `${name} (один)` })
      .first()
      .click();
    await page.getByRole('button', { name: 'Изменить ивент' }).click();
    await edit.getByRole('combobox', { name: 'Изменить', exact: true }).selectOption('SERIES');
    await edit.getByLabel('Название').fill(`${name} (все)`);
    if (process.env.CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: 'docs/screenshots/event-recurrence-edit-mobile.png' });
    }
    await edit.getByRole('button', { name: 'Сохранить' }).click();
    await expect(edit).toBeHidden();
    expect((await readSeries()).slice(0, 2).map((event) => event.name)).toEqual([
      `${name} (все)`,
      `${name} (все)`,
    ]);

    if (process.env.CAPTURE_SCREENSHOTS) await page.setViewportSize({ width: 1280, height: 900 });
    await selectFirst();
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    const cancel = page.getByRole('dialog', { name: 'Отменить повторяющийся ивент' });
    if (process.env.CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: 'docs/screenshots/event-recurrence-cancel-desktop.png' });
    }
    await cancel.getByRole('button', { name: 'Этот ивент' }).click();
    await expect(cancel).toBeHidden();
    expect((await readSeries()).slice(0, 2).map((event) => event.status)).toEqual([
      'CANCELLED',
      'PLANNED',
    ]);

    eventId = second!.id;
    if (process.env.CAPTURE_SCREENSHOTS) await page.setViewportSize({ width: 390, height: 844 });
    await selectFirst();
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    if (process.env.CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: 'docs/screenshots/event-recurrence-cancel-mobile.png' });
    }
    await cancel.getByRole('button', { name: 'Всю серию' }).click();
    await expect(cancel).toBeHidden();
    expect((await readSeries()).every((event) => event.status === 'CANCELLED')).toBe(true);
  } finally {
    if (seriesId) {
      const deleted = await context.request.delete(`/api/events/series/${seriesId}`);
      if (!deleted.ok() && eventId) {
        await context.request.post(`/api/events/${eventId}/status`, {
          data: { status: 'CANCELLED', cancelScope: 'SERIES' },
        });
      }
    }
  }
});

test(
  'чек-ин в браузере подтверждается один раз на фазу и начисляет ДКП',
  { tag: '@mobile' },
  async ({ browser, context: member, page, isMobile }) => {
    const officer = await browser.newContext({ baseURL: 'http://localhost:3090' });
    // Имя уникально для запуска: завершённый ивент с историей чек-ина нельзя
    // ни отменить, ни удалить, и следующий прогон не должен открыть чужой.
    const name = `Проверка чек-ина ${Date.now()}`;
    let eventId: string | undefined;
    try {
      await officer.request.post('/api/auth/test-login', { data: { username: 'test-officer' } });
      const { user: me } = await (await officer.request.get('/api/auth/me')).json();
      const types = await (await officer.request.get('/api/event-types')).json();
      const created = await officer.request.post('/api/events', {
        data: {
          name,
          eventTypeId: types[0].id,
          mode: 'PVE',
          // Начало через полтора часа: окно стартового кода открывает только кнопка.
          startsAt: new Date(Date.now() + 5400000).toISOString(),
          endsAt: new Date(Date.now() + 9000000).toISOString(),
          raidLeadId: me.memberId,
          dkpReward: 10,
        },
      });
      expect(created.ok()).toBe(true);
      eventId = (await created.json()).id;
      await member.request.post('/api/auth/test-login', { data: { username: 'test-member' } });
      await member.request.get('/api/auth/me');
      const before = await (await member.request.get('/api/dashboard/wallet')).json();
      const notLaunched = await (
        await officer.request.get(`/api/events/${eventId}/checkin/code`)
      ).json();
      expect(notLaunched).toMatchObject({ windowState: 'NOT_OPEN_YET', code: '' });
      // «Начать ивент» задолго до планового начала открывает окно стартового кода.
      expect(
        (
          await officer.request.post(`/api/events/${eventId}/status`, {
            data: { status: 'RUNNING' },
          })
        ).ok(),
      ).toBe(true);
      const codeResponse = await officer.request.get(`/api/events/${eventId}/checkin/code`);
      const code = await codeResponse.json();
      expect(codeResponse.ok(), JSON.stringify(code)).toBe(true);
      expect(code.windowState).toBe('ACTIVE');
      await page.goto('/schedule');
      const event = page.getByRole('button', { name: new RegExp(name) }).first();
      await event.click();
      if (isMobile) {
        const eventDialog = page.getByRole('dialog', { name, exact: true });
        await expect(eventDialog).toBeInViewport();
        await eventDialog.getByRole('button', { name: 'Закрыть окно' }).tap();
        await expect(event).toBeFocused();
        await event.tap();
      }
      const choice = page.getByRole('button', { name: code.code, exact: true });
      await choice.click();
      const dialog = page.getByRole('dialog', { name: `Код ${code.code} — подтвердить?` });
      await expect(dialog).toBeVisible();
      if (process.env.CAPTURE_SCREENSHOTS)
        await page.screenshot({
          path: `docs/screenshots/stage5-checkin-${isMobile ? 'mobile' : 'desktop'}.png`,
        });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(choice).toBeFocused();
      await choice.click();
      await dialog.getByRole('button', { name: 'Подтвердить' }).click();
      await expect(page.getByText(/Отмечены \(старт\).*ДКП начислены/)).toBeVisible();
      const after = await (await member.request.get('/api/dashboard/wallet')).json();
      expect(after.balance - before.balance).toBe(5);
      expect(
        (
          await member.request.post(`/api/events/${eventId}/checkin/me`, {
            data: { code: code.code },
          })
        ).status(),
      ).toBe(409);
      // «Завершить ивент» задолго до планового окончания открывает окно финального кода.
      // Запрос FINISHED — как у вкладки, открытой до статуса «Подведение итогов»
      // (#399): обязательный ивент ждёт итогов, а не завершён.
      expect(
        (
          await officer.request.post(`/api/events/${eventId}/status`, {
            data: { status: 'FINISHED' },
          })
        ).ok(),
      ).toBe(true);
      const eventStatus = async (): Promise<string> =>
        ((await (await officer.request.get(`/api/events/${eventId}`)).json()) as { status: string })
          .status;
      expect(await eventStatus()).toBe('FINALIZING');
      const finalCode = await (
        await officer.request.get(`/api/events/${eventId}/checkin/code`)
      ).json();
      expect(finalCode.phase).toBe('END');
      expect(finalCode.windowState).toBe('ACTIVE');
      await expect(page.getByText('Отметиться кодом (финал):')).toBeVisible({ timeout: 15_000 });
      await page.getByRole('button', { name: finalCode.code, exact: true }).click();
      await page
        .getByRole('dialog', { name: `Код ${finalCode.code} — подтвердить?` })
        .getByRole('button', { name: 'Подтвердить' })
        .click();
      await expect(page.getByText(/Отмечены \(финал\).*ДКП начислены/)).toBeVisible();
      const final = await (await member.request.get('/api/dashboard/wallet')).json();
      expect(final.balance - after.balance).toBe(5);
    } finally {
      if (eventId) {
        // Оконченный рейд не отменить (#399): ивент завершаем пустым пакетом итогов.
        await officer.request.post(`/api/events/${eventId}/conduct/summary`, {
          data: { requestId: randomUUID(), actions: [] },
        });
        await officer.request.post(`/api/events/${eventId}/status`, {
          data: { status: 'CANCELLED' },
        });
      }
      await officer.close();
    }
  },
);

test(
  '«Завершить ивент» переводит ивент в «Подведение итогов»; итоги подтверждает «Подвести итоги» (#399)',
  { tag: '@mobile' },
  async ({ browser, context: member, page }) => {
    // Два браузерных контекста и переходы между экранами: dev-сервер компилирует
    // страницы при первом открытии.
    test.setTimeout(180_000);
    const officer = await browser.newContext({
      baseURL: 'http://localhost:3090',
      viewport: page.viewportSize() ?? undefined,
    });
    const officerPage = await officer.newPage();
    // Имена уникальны для запуска: оконченный ивент с историей чек-ина нельзя
    // удалить. Имя не должно содержать названий статусов — иначе проверка бейджа
    // в карточке сработает по имени события.
    const name = `Осада крепости ${Date.now()}`;
    const sentinelName = `Контракты ${Date.now()}`;
    let eventId: string | undefined;
    let sentinelId: string | undefined;
    const eventStatus = async (): Promise<string> =>
      ((await (await officer.request.get(`/api/events/${eventId}`)).json()) as { status: string })
        .status;
    try {
      await officer.request.post('/api/auth/test-login', { data: { username: 'test-officer' } });
      const { user: me } = await (await officer.request.get('/api/auth/me')).json();
      const types = await (await officer.request.get('/api/event-types')).json();
      // Рейд шёл в первый день текущей недели и окончен позже планового времени.
      // Список недели отсортирован по времени начала, поэтому строка остаётся
      // на первой странице при любом числе чужих событий.
      const startsAt = new Date();
      startsAt.setHours(0, 5, 0, 0);
      startsAt.setDate(startsAt.getDate() - ((startsAt.getDay() + 6) % 7));
      const createEvent = async (eventName: string, offsetMinutes: number): Promise<string> => {
        const start = new Date(startsAt.getTime() + offsetMinutes * 60_000);
        const created = await officer.request.post('/api/events', {
          data: {
            name: eventName,
            eventTypeId: types[0].id,
            mode: 'PVE',
            startsAt: start.toISOString(),
            endsAt: new Date(start.getTime() + 7_200_000).toISOString(),
            raidLeadId: me.memberId,
            dkpReward: 10,
          },
        });
        expect(created.ok(), eventName).toBe(true);
        return (await created.json()).id as string;
      };
      eventId = await createEvent(name, 0);
      sentinelId = await createEvent(sentinelName, 125);
      await member.request.post('/api/auth/test-login', { data: { username: 'test-member' } });
      await member.request.get('/api/auth/me');

      const row = (): Locator =>
        officerPage.getByRole('button', { name: new RegExp(name) }).first();
      const card = (): Locator => officerPage.getByRole('heading', { name: new RegExp(name) });
      const cardStatus = (label: string): Locator => card().getByText(label, { exact: true });
      // Управляющий оканчивает рейд кнопкой в карточке. Первый заход на страницу
      // на холодном dev-сервере долго компилируется.
      await officerPage.goto('/schedule');
      await expect(row()).toBeVisible({ timeout: 60_000 });
      await row().click();
      await officerPage.getByRole('button', { name: 'Начать ивент' }).click();
      await officerPage
        .getByRole('dialog', { name: 'Начать ивент?' })
        .getByRole('button', { name: 'Начать', exact: true })
        .click();
      await expect(officerPage.getByText('Отметиться кодом (старт):')).toBeVisible();
      await expect(
        officerPage.getByRole('group', { name: 'Мой чек-ин (старт)' }).getByRole('button'),
      ).toHaveCount(4);
      await expect(cardStatus('Идёт')).toBeVisible();
      await officerPage.getByRole('button', { name: 'Завершить ивент' }).click();
      await officerPage
        .getByRole('dialog', { name: 'Завершить ивент?' })
        .getByRole('button', { name: 'Завершить', exact: true })
        .click();
      await expect(cardStatus('Подведение итогов')).toBeVisible({ timeout: 30_000 });
      await expect(
        officerPage.getByText('Окно финального кода открыто. Проверьте отметки и подведите итоги.'),
      ).toBeVisible();
      await expect(officerPage.getByText('Отметиться кодом (финал):')).toBeVisible();
      const ownFinalCheckIn = officerPage.getByRole('group', { name: 'Мой чек-ин (финал)' });
      await expect(ownFinalCheckIn.getByRole('button')).toHaveCount(4);
      await expect(officerPage.getByRole('group', { name: 'Мой чек-ин (старт)' })).toHaveCount(0);
      if (process.env.CAPTURE_SCREENSHOTS) {
        const layout = (page.viewportSize()?.width ?? 1280) < 1024 ? 'mobile' : 'desktop';
        await officerPage.getByText('Без КП', { exact: false }).first().click();
        await officerPage
          .getByText('Окно финального кода открыто. Проверьте отметки и подведите итоги.')
          .scrollIntoViewIfNeeded();
        await officerPage.screenshot({
          path: `docs/screenshots/400-schedule-message-${layout}.png`,
        });
      }
      // Статус и окно сверяем на сервере.
      const finalCode = await (
        await officer.request.get(`/api/events/${eventId}/checkin/code`)
      ).json();
      expect(finalCode.phase).toBe('END');
      expect(finalCode.windowState).toBe('ACTIVE');
      expect(await eventStatus()).toBe('FINALIZING');
      // Участники отмечаются финальным кодом, пока открыто окно.
      expect(
        (
          await member.request.post(`/api/events/${eventId}/checkin/me`, {
            data: { code: finalCode.code },
          })
        ).ok(),
      ).toBe(true);

      // Список событий показывает статус и не затемняет строку; отменить ивент нельзя.
      await officerPage.goto('/schedule');
      await expect(row()).toContainText('Подведение итогов');
      await expect(row()).toHaveCSS('opacity', '1');
      expect(
        (
          await officer.request.post(`/api/events/${eventId}/status`, {
            data: { status: 'CANCELLED' },
          })
        ).status(),
      ).toBe(409);
      await row().click();
      // Карточка открыта и ждёт итогов — только тогда проверяем отсутствие кнопок.
      await expect(officerPage.getByRole('link', { name: 'Подвести итоги' })).toBeVisible();
      await expect(officerPage.getByRole('button', { name: 'Завершить ивент' })).toHaveCount(0);
      await expect(officerPage.getByRole('button', { name: 'Отменить', exact: true })).toHaveCount(
        0,
      );

      // Итоги без правок: кнопка в карточке ведёт на страницу проведения.
      await officerPage.getByRole('link', { name: 'Подвести итоги' }).click();
      await expect(officerPage).toHaveURL(new RegExp(`/schedule/${eventId}/conduct$`), {
        timeout: 60_000,
      });
      await expect(officerPage.getByRole('heading', { name: `Проведение: ${name}` })).toBeVisible({
        timeout: 30_000,
      });
      await expect(officerPage.getByText('Подведение итогов').first()).toBeVisible();
      await expect(
        officerPage.getByText(
          'Корректировок нет — итоги будут подтверждены как есть, ивент станет «Завершён».',
        ),
      ).toBeVisible();
      const apply = officerPage.getByRole('button', { name: 'Подвести итоги' });
      await expect(apply).toBeEnabled();
      await apply.click();
      await expect(
        officerPage.getByText('Итоги подведены — ивент завершён. Корректировок: 0.'),
      ).toBeVisible();
      // Страница перечитана: статус «Подведение итогов» и подсказка ожидания ушли.
      await expect(officerPage.getByText('Подведение итогов')).toHaveCount(0, {
        timeout: 30_000,
      });
      expect(await eventStatus()).toBe('FINISHED');

      // Завершённый ивент список недели скрывает; соседняя строка загружена —
      // значит, список уже отрисован.
      await officerPage.goto('/schedule');
      await expect(officerPage.getByRole('button', { name: new RegExp(sentinelName) })).toBeVisible(
        { timeout: 30_000 },
      );
      await expect(row()).toHaveCount(0);
    } finally {
      if (sentinelId)
        expect((await officer.request.delete(`/api/events/${sentinelId}`)).ok()).toBe(true);
      if (eventId) {
        // Если проверка оборвалась до «Подвести итоги»: ждущий ивент завершаем
        // пустым пакетом итогов, идущий — отменяем.
        await officer.request.post(`/api/events/${eventId}/conduct/summary`, {
          data: { requestId: randomUUID(), actions: [] },
        });
        await officer.request.post(`/api/events/${eventId}/status`, {
          data: { status: 'CANCELLED' },
        });
      }
      await officer.close();
    }
  },
);

test(
  'Офицер выставляет лот со свойством, Глава досрочно завершает его из карточки',
  { tag: '@mobile' },
  async ({ context, page, isMobile, browserName }) => {
    const itemName = `Клинок сумерек ${randomUUID().slice(0, 6)}`;
    const property = 'Шанс критического удара';
    await context.request.post('/api/auth/test-login', { data: { username: 'test-officer' } });
    const { user: officer } = await (await context.request.get('/api/auth/me')).json();
    expect(officer.rank).toBe('OFFICER');
    const item = await context.request.post('/api/items', {
      data: { name: itemName, targetRoles: ['ALL'], defaultStartPrice: 100 },
    });
    expect(item.ok()).toBe(true);

    await page.goto('/auction');
    let lotId: string | undefined;
    try {
      await page.getByRole('button', { name: 'Создать лот', exact: true }).click();
      const create = page.getByRole('dialog', { name: 'Новый лот из хранилища гильдии' });
      await create.getByRole('combobox', { name: 'Предмет из справочника' }).fill(itemName);
      await create.getByRole('option', { name: itemName, exact: true }).click();
      await expect(create.getByLabel('Стартовая цена', { exact: true })).toHaveValue('100');
      await create.getByLabel('Свойство', { exact: true }).fill(property);
      if (process.env.CAPTURE_SCREENSHOTS && browserName === 'chromium') {
        const viewport = page.viewportSize();
        if (isMobile && viewport) {
          await page.setViewportSize({ width: viewport.width, height: viewport.height + 100 });
        }
        await page.screenshot({
          path: `docs/screenshots/424-officer-lot-${isMobile ? 'mobile' : 'desktop'}.png`,
        });
        if (isMobile && viewport) await page.setViewportSize(viewport);
      }
      const created = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/auctions' &&
          response.request().method() === 'POST',
      );
      await create.getByRole('button', { name: 'Создать лот', exact: true }).click();
      const response = await created;
      expect(response.ok()).toBe(true);
      lotId = (await response.json()).id;
      const lot = page.getByRole('group', { name: `Лот ${itemName}`, exact: true });
      await expect(lot).toBeVisible();
      const forbidden = await context.request.post(`/api/auctions/${lotId}/close`, {
        data: { comment: 'Проверка прав автора лота' },
      });
      expect(forbidden.status()).toBe(403);

      await context.request.post('/api/auth/test-login', { data: { username: 'test-leader' } });
      expect((await context.request.get('/api/auth/me')).ok()).toBe(true);
      await page.reload();
      await lot.getByRole('button', { name: 'Открыть' }).click();
      const details = page.getByRole('dialog', { name: `Лот: ${itemName}` });
      await expect(details.getByText(`Свойство: ${property}`)).toBeVisible();
      if (process.env.CAPTURE_SCREENSHOTS && browserName === 'chromium') {
        await page.screenshot({
          path: `docs/screenshots/417-lot-property-${isMobile ? 'mobile' : 'desktop'}.png`,
        });
      }

      await details.getByRole('button', { name: 'Завершить досрочно' }).click();
      const finish = page.getByRole('dialog', { name: `Завершить досрочно: ${itemName}` });
      await expect(finish.getByText('Причина попадёт в уведомление в Discord.')).toBeVisible();
      await finish.getByRole('button', { name: 'Завершить торги' }).click();
      await expect(finish.getByText('Укажите причину действия')).toBeVisible();
      await finish.getByLabel('Причина (попадёт в аудит)').fill('Проверка досрочного завершения');
      const closed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/auctions/${lotId}/close` &&
          response.request().method() === 'POST',
      );
      await finish.getByRole('button', { name: 'Завершить торги' }).click();
      expect((await closed).ok()).toBe(true);
      lotId = undefined;
      await expect(
        details.getByText('Лот завершён без ставок — предмет остаётся в гильдии.'),
      ).toBeVisible();
    } finally {
      if (lotId) {
        await context.request.post('/api/auth/test-login', { data: { username: 'test-leader' } });
        await context.request.get('/api/auth/me');
        await context.request.post(`/api/auctions/${lotId}/cancel`, {
          data: { comment: 'Завершение браузерной проверки' },
        });
      }
    }
  },
);

test(
  'аукцион принимает ставку и сохраняет доступную ширину окна',
  { tag: '@mobile' },
  async ({ browser, context: member, page, isMobile }) => {
    const itemName = `Лот браузерной проверки ${Date.now()}`;
    const leader = await browser.newContext({ baseURL: 'http://localhost:3090' });
    let lotId: string | undefined;
    try {
      await leader.request.post('/api/auth/test-login', { data: { username: 'test-leader' } });
      await leader.request.get('/api/auth/me');
      const item = await leader.request.post('/api/items', {
        data: { name: itemName, targetRoles: ['ALL'], defaultStartPrice: 1 },
      });
      expect(item.ok()).toBe(true);
      const lot = await leader.request.post('/api/auctions', {
        data: {
          itemId: (await item.json()).id,
          startPrice: 1,
          step: 1,
          timerKind: 'OPENING',
          durationValue: 2,
          durationUnit: 'DAYS',
          antiSnipeSec: 0,
        },
      });
      expect(lot.ok()).toBe(true);
      lotId = (await lot.json()).id;
      await member.request.post('/api/auth/test-login', { data: { username: 'test-member' } });
      await member.request.get('/api/auth/me');
      await page.goto('/auction');
      await page
        .getByRole('group', { name: `Лот ${itemName}`, exact: true })
        .getByRole('button', { name: 'Открыть' })
        .click();
      const dialog = page.getByRole('dialog', { name: `Лот: ${itemName}` });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(/История ставок/)).toBeVisible();
      await dialog.getByLabel('Сумма ставки').fill('1');
      if (isMobile) await expect(dialog.getByLabel('Сумма ставки')).toHaveCSS('font-size', '16px');
      await dialog.getByRole('button', { name: 'Сделать ставку' }).click();
      await expect(dialog.getByText(/вы ведёте/i)).toBeVisible();
      await expect(dialog.getByText('Ставка принята.')).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      if (process.env.CAPTURE_SCREENSHOTS)
        await page.screenshot({
          path: `docs/screenshots/stage5-auction-${isMobile ? 'mobile' : 'desktop'}.png`,
        });
    } finally {
      if (lotId)
        expect(
          (
            await leader.request.post(`/api/auctions/${lotId}/cancel`, {
              data: { comment: 'Завершение браузерной проверки' },
            })
          ).ok(),
        ).toBe(true);
      await leader.close();
    }
  },
);

test(
  'Глава начинает торги лота заново и отменяет его из карточки; рядовому действия закрыты (#386)',
  { tag: '@mobile' },
  async ({ browser, context, page, isMobile }) => {
    const itemName = `Лот перезапуска ${Date.now()}`;
    const leader = await browser.newContext({
      baseURL: 'http://localhost:3090',
      viewport: page.viewportSize() ?? undefined,
    });
    let lotId: string | undefined;
    try {
      await leader.request.post('/api/auth/test-login', { data: { username: 'test-leader' } });
      await leader.request.get('/api/auth/me');
      const item = await leader.request.post('/api/items', {
        data: { name: itemName, targetRoles: ['ALL'], defaultStartPrice: 5 },
      });
      expect(item.ok()).toBe(true);
      const lot = await leader.request.post('/api/auctions', {
        data: {
          itemId: (await item.json()).id,
          startPrice: 5,
          step: 1,
          timerKind: 'FIRST_BID',
          durationValue: 10,
          durationUnit: 'MINUTES',
          antiSnipeSec: 30,
          noBidTimeoutSec: 120,
        },
      });
      expect(lot.ok()).toBe(true);
      lotId = (await lot.json()).id;

      // Рядовой: перезапуск и отмена закрыты на API — лот не меняется.
      await context.request.post('/api/auth/test-login', { data: { username: 'test-member' } });
      await context.request.get('/api/auth/me');
      for (const action of ['restart', 'cancel']) {
        const denied = await context.request.post(`/api/auctions/${lotId}/${action}`, {
          data: { comment: 'попытка рядового' },
        });
        expect(denied.status()).toBe(403);
      }
      const placed = await context.request.post(`/api/auctions/${lotId}/bids`, {
        data: { amount: 5 },
      });
      expect(placed.status()).toBe(201);

      // …и в интерфейсе: в карточке рядового этих действий нет.
      await page.goto('/auction');
      await page
        .getByRole('group', { name: `Лот ${itemName}`, exact: true })
        .getByRole('button', { name: 'Открыть' })
        .click();
      const memberCard = page.getByRole('dialog', { name: `Лот: ${itemName}` });
      await expect(memberCard).toBeVisible();
      // история и минимум ставки приходят по realtime: на холодном дев-сервере
      // подключение занимает дольше обычных 5 с
      await expect(memberCard.getByText('Ваша ставка (мин. 6 ДКП)')).toBeVisible({
        timeout: 15_000,
      });
      await expect(memberCard.getByRole('button', { name: 'Начать заново' })).toHaveCount(0);
      await expect(memberCard.getByRole('button', { name: 'Отменить лот' })).toHaveCount(0);

      // Глава: перезапуск из карточки — подтверждение требует причину.
      const leaderPage = await leader.newPage();
      await leaderPage.goto('/auction');
      await leaderPage
        .getByRole('group', { name: `Лот ${itemName}`, exact: true })
        .getByRole('button', { name: 'Открыть' })
        .click();
      const card = leaderPage.getByRole('dialog', { name: `Лот: ${itemName}` });
      await expect(card).toBeVisible();
      await expect(card.getByRole('button', { name: 'Начать заново' })).toBeVisible();
      await card.getByRole('button', { name: 'Начать заново' }).click();
      const restart = leaderPage.getByRole('dialog', { name: `Начать лот заново: ${itemName}` });
      await expect(restart).toBeVisible();
      await restart.getByRole('button', { name: 'Начать заново' }).click();
      await expect(restart.getByText('Укажите причину действия')).toBeVisible();
      if (isMobile) {
        expect(
          await leaderPage.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        expect(await restart.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      }
      await restart.getByLabel('Причина (попадёт в аудит)').fill('договорились переиграть');
      await restart.getByRole('button', { name: 'Начать заново' }).click();
      await expect(
        card.getByText(
          'Торги начаты заново: ставки прежнего раунда сняты, замороженные очки возвращены.',
        ),
      ).toBeVisible();
      await expect(card.getByText('Ставок пока нет — будете первым.')).toBeVisible();
      await expect(card.getByText('Ваша ставка (мин. 5 ДКП)')).toBeVisible();
      // Открытая карточка рядового получила те же данные по realtime, без перезагрузки.
      await expect(memberCard.getByText('Ставок пока нет — будете первым.')).toBeVisible({
        timeout: 15_000,
      });
      await expect(memberCard.getByText('Ваша ставка (мин. 5 ДКП)')).toBeVisible();

      // Отмена из карточки — тоже с причиной.
      await card.getByRole('button', { name: 'Отменить лот' }).click();
      const cancel = leaderPage.getByRole('dialog', { name: `Отменить лот: ${itemName}` });
      await cancel.getByLabel('Причина (попадёт в аудит)').fill('остановили торги');
      await cancel.getByRole('button', { name: 'Отменить лот' }).click();
      await expect(card.getByText('Лот отменён: заморозки сняты, списаний нет.')).toBeVisible();
      await expect(card.getByText('Отменён', { exact: true })).toBeVisible();
      await expect(memberCard.getByText('Отменён', { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await expect(memberCard.getByText(/Лот отменён: ставки не участвуют в торгах/)).toBeVisible();
      await expect(memberCard.getByRole('button', { name: 'Сделать ставку' })).toHaveCount(0);

      // Итог на сервере: лот в «Отменённых», ставки не принимаются, аудит с причинами.
      const cancelled = await listAll<{ id: string }>(
        context.request,
        '/api/auctions?status=CANCELLED',
      );
      expect(cancelled.some((row) => row.id === lotId)).toBe(true);
      const lateBid = await context.request.post(`/api/auctions/${lotId}/bids`, {
        data: { amount: 6 },
      });
      expect(lateBid.status()).toBe(409);
      for (const [action, expected] of [
        ['AUCTION_RESTART', ['начат заново', 'снято ставок 1', 'Причина: договорились переиграть']],
        ['AUCTION_CANCEL', ['отменён', 'Причина: остановили торги']],
      ] as const) {
        const audit = await (
          await leader.request.get(`/api/audit?entityType=Auction&action=${action}&limit=20`)
        ).json();
        const facts = (audit.entries as Array<{ entityId: string; comment: string }>)
          .filter((entry) => entry.entityId === lotId)
          .map((entry) => entry.comment);
        expect(
          facts.some((comment) => expected.every((part) => comment.includes(part))),
          `${action}: ${JSON.stringify(facts)}`,
        ).toBe(true);
      }
      lotId = undefined; // лот уже отменён — в finally нечего подчищать
    } finally {
      // Уборка не должна заслонять настоящую ошибку: 409 — лот уже отменён.
      if (lotId) {
        const cleanup = await leader.request.post(`/api/auctions/${lotId}/cancel`, {
          data: { comment: 'Завершение браузерной проверки' },
        });
        expect([200, 201, 409]).toContain(cleanup.status());
      }
      await leader.close();
    }
  },
);

test(
  'лот с победителем ждёт выдачи: Офицер отмечает выдачу из списка, Глава — из карточки (#388)',
  { tag: '@mobile' },
  async ({ browser, context: member, page, isMobile }, testInfo) => {
    // Три учётные записи, три страницы и около сорока обращений к API — сценарий
    // длиннее соседних, и стандартных 30 с может не хватить: один локальный
    // прогон (04.12.2026) остановился на «Загрузка…», точная причина не установлена.
    test.setTimeout(60_000);
    const stamp = Date.now();
    const staffItem = `Посох ожидания выдачи ${stamp}`;
    const cardItem = `Щит подтверждения выдачи ${stamp}`;
    const viewport = page.viewportSize() ?? undefined;
    /** Снимок для docs/screenshots: десктоп и мобильный webkit — светлая тема, мобильный chromium — тёмная. */
    const shot = (name: string) =>
      `docs/screenshots/388-${name}-${isMobile ? 'mobile' : 'desktop'}${
        testInfo.project.name === 'mobile-chromium' ? '-dark' : ''
      }.png`;
    const leader = await browser.newContext({ baseURL: 'http://localhost:3090', viewport });
    const officer = await browser.newContext({ baseURL: 'http://localhost:3090', viewport });
    /** Лоты, которые ещё можно отменить, если сценарий оборвался на действующем лоте. */
    const cancellable: string[] = [];
    try {
      type User = { memberId: string };
      const enter = async (who: typeof leader, username: string): Promise<User> => {
        await who.request.post('/api/auth/test-login', { data: { username } });
        return (await (await who.request.get('/api/auth/me')).json()).user;
      };
      const leaderUser = await enter(leader, 'test-leader');
      const officerUser = await enter(officer, 'test-officer');
      const memberUser = await enter(member, 'test-member');
      const roster = (await (await leader.request.get('/api/members')).json()) as Array<{
        id: string;
        nickname: string;
      }>;
      const nickname = (user: User) => roster.find((row) => row.id === user.memberId)!.nickname;
      // Ставки сценария — на собственные ДКП рядового: начисляем их идемпотентно,
      // чтобы проверка не зависела от порядка соседних сценариев.
      const funded = await leader.request.post('/api/dkp/admin-grants', {
        data: {
          requestId: grantRequestId(memberUser.memberId),
          memberId: memberUser.memberId,
          amount: 100,
          comment: 'Подготовка браузерной проверки выдачи',
        },
      });
      expect([200, 201], await funded.text()).toContain(funded.status());

      /** Лот «живая раздача» вне ивента: старт 5, шаг 1 — одна ставка и досрочное завершение. */
      const createLot = async (itemName: string) => {
        const item = await leader.request.post('/api/items', {
          data: { name: itemName, targetRoles: ['ALL'], defaultStartPrice: 5 },
        });
        expect(item.ok(), await item.text()).toBe(true);
        const lot = await leader.request.post('/api/auctions', {
          data: {
            itemId: (await item.json()).id,
            startPrice: 5,
            step: 1,
            timerKind: 'FIRST_BID',
            durationValue: 10,
            durationUnit: 'MINUTES',
            antiSnipeSec: 30,
            noBidTimeoutSec: 120,
          },
        });
        expect(lot.ok(), await lot.text()).toBe(true);
        const lotId = (await lot.json()).id as string;
        cancellable.push(lotId);
        return lotId;
      };
      type FinishedRow = { id: string; status: string; winner: Record<string, unknown> | null };
      /** Строка лота на общей вкладке «Завершённые» (нет — undefined). */
      const finishedRow = async (lotId: string): Promise<FinishedRow | undefined> =>
        (await listAll<FinishedRow>(leader.request, '/api/auctions?status=CLOSED')).find(
          (row) => row.id === lotId,
        );
      const lootRow = async (lotId: string) =>
        (
          (await (
            await member.request.get(`/api/auctions/loot-log?memberId=${memberUser.memberId}`)
          ).json()) as { entries: Array<Record<string, unknown>> }
        ).entries.find((row) => row.lotId === lotId);
      /** Вычисленный фон карточки и «приглушённый» фон темы — в одном формате. */
      const backgroundOf = (p: Page, lotName: string) =>
        p
          .getByRole('group', { name: `Лот ${lotName}`, exact: true })
          .evaluate((node) => getComputedStyle(node).backgroundColor);
      const mutedBackground = (p: Page) =>
        p.evaluate(() => {
          const probe = document.createElement('div');
          probe.style.background = 'var(--bg-surface-muted)';
          document.body.append(probe);
          const color = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return color;
        });

      /** Ставка рядового и досрочное завершение: лот с победителем ждёт выдачи. */
      const awaitingLot = async (itemName: string, comment: string) => {
        const lotId = await createLot(itemName);
        const bid = await member.request.post(`/api/auctions/${lotId}/bids`, {
          data: { amount: 5 },
        });
        expect(bid.status(), await bid.text()).toBe(201);
        const closed = await leader.request.post(`/api/auctions/${lotId}/close`, {
          data: { comment },
        });
        expect([200, 201], await closed.text()).toContain(closed.status());
        expect(await closed.json()).toMatchObject({
          lot: { status: 'PENDING_HANDOFF' },
          winner: {
            memberId: memberUser.memberId,
            finalPrice: 5,
            handedOffAt: null,
            handedOffBy: null,
          },
        });
        cancellable.splice(cancellable.indexOf(lotId), 1); // ждущий выдачи лот не отменить
        return lotId;
      };

      // ── Два лота с победителем ждут выдачи ──
      const staffLot = await awaitingLot(staffItem, 'предмет передали сразу');
      const cardLot = await awaitingLot(cardItem, 'выдача на месте');
      // «Завершённые» — общая вкладка: ожидающие лоты с победителем и без отметки
      for (const lotId of [staffLot, cardLot]) {
        expect(await finishedRow(lotId)).toMatchObject({
          status: 'PENDING_HANDOFF',
          winner: { handedOffAt: null, handedOffBy: null },
        });
      }
      expect(await lootRow(staffLot)).toMatchObject({
        lotStatus: 'PENDING_HANDOFF',
        handedOffAt: null,
      });
      // ставки прекращены; рядовой подтвердить выдачу не может — сервер проверяет сам
      expect(
        (
          await member.request.post(`/api/auctions/${staffLot}/bids`, { data: { amount: 6 } })
        ).status(),
      ).toBe(409);
      expect(
        (
          await member.request.post(`/api/auctions/${staffLot}/handoff`, {
            data: { winnerId: memberUser.memberId },
          })
        ).status(),
      ).toBe(403);

      // Рядовой в интерфейсе: статус и победитель видны, кнопки выдачи нет.
      await page.goto('/auction');
      await page.getByRole('tab', { name: 'Завершённые' }).click();
      const memberRow = page.getByRole('group', { name: `Лот ${staffItem}`, exact: true });
      await expect(memberRow.getByText('Ожидает выдачи', { exact: true })).toBeVisible();
      await expect(memberRow.getByText(/победитель/)).toBeVisible();
      await expect(memberRow.getByRole('button', { name: 'Отметить выдачу' })).toHaveCount(0);
      await memberRow.getByRole('button', { name: 'Открыть' }).click();
      const memberCard = page.getByRole('dialog', { name: `Лот: ${staffItem}` });
      // итог торгов приходит по realtime: на холодном дев-сервере дольше обычных 5 с
      await expect(memberCard.getByText(/Ставки прекращены, предмет ждёт выдачи/)).toBeVisible({
        timeout: 15_000,
      });
      await expect(memberCard.getByRole('button', { name: 'Отметить выдачу' })).toHaveCount(0);
      await expect(memberCard.getByRole('button', { name: 'Сделать ставку' })).toHaveCount(0);

      // Офицер: у обоих ожидающих лотов кнопка рядом с «Открыть»; карточки ещё не приглушены.
      const officerPage = await officer.newPage();
      await officerPage.goto('/auction');
      await officerPage.getByRole('tab', { name: 'Завершённые' }).click();
      const officerHandoff = officerPage
        .getByRole('group', { name: `Лот ${staffItem}`, exact: true })
        .getByRole('button', { name: 'Отметить выдачу' });
      await expect(officerHandoff).toBeVisible();
      await expect(
        officerPage
          .getByRole('group', { name: `Лот ${cardItem}`, exact: true })
          .getByRole('button', { name: 'Отметить выдачу' }),
      ).toBeVisible();
      const muted = await mutedBackground(officerPage);
      expect(await backgroundOf(officerPage, staffItem)).not.toBe(muted);
      expect(await backgroundOf(officerPage, cardItem)).not.toBe(muted);

      await officerHandoff.click();
      const officerConfirm = officerPage.getByRole('dialog', {
        name: `Отметить выдачу: ${staffItem}`,
      });
      await expect(officerConfirm).toBeVisible();
      await officerConfirm.getByRole('button', { name: 'Отметить выдачу' }).click();
      await expect(officerConfirm).toHaveCount(0);
      // список обновлён после ответа: «Завершён», карточка приглушена, кнопка исчезла;
      // второй лот ждёт выдачи — обычная карточка со своей кнопкой
      const officerRow = officerPage.getByRole('group', { name: `Лот ${staffItem}`, exact: true });
      await expect(officerRow.getByText('Завершён', { exact: true })).toBeVisible();
      await expect(officerRow.getByRole('button', { name: 'Отметить выдачу' })).toHaveCount(0);
      await expect(officerRow.getByRole('button', { name: 'Открыть' })).toBeVisible();
      await expect.poll(() => backgroundOf(officerPage, staffItem)).toBe(muted);
      expect(await backgroundOf(officerPage, cardItem)).not.toBe(muted);
      if (process.env.CAPTURE_SCREENSHOTS) {
        await officerPage.screenshot({ path: shot('lot-list'), fullPage: true });
        // тёмная тема десктопа — тот же список после переключения темы шапкой;
        // тема выбирается при загрузке, эмуляция media на живой странице не действует
        if (!isMobile) {
          const toggleTheme = officerPage.getByRole('button', { name: 'Переключить тему' });
          await toggleTheme.click();
          await officerPage.screenshot({
            path: 'docs/screenshots/388-lot-list-desktop-dark.png',
            fullPage: true,
          });
          await toggleTheme.click();
        }
      }

      // Сервер: автор и время сохранены, повторное подтверждение ничего не меняет.
      const handed = await finishedRow(staffLot);
      expect(handed).toMatchObject({
        status: 'CLOSED',
        winner: { handedOffBy: nickname(officerUser) },
      });
      expect(handed?.winner?.handedOffAt).toBeTruthy();
      expect(await lootRow(staffLot)).toMatchObject({ lotStatus: 'CLOSED' });
      const again = await officer.request.post(`/api/auctions/${staffLot}/handoff`, {
        data: { winnerId: memberUser.memberId },
      });
      expect([200, 201]).toContain(again.status());
      expect(await again.json()).toMatchObject({
        repeated: true,
        winner: { handedOffAt: handed?.winner?.handedOffAt },
      });
      const audit = await (
        await leader.request.get(
          '/api/audit?entityType=Auction&action=AUCTION_HANDOFF_CONFIRM&limit=50',
        )
      ).json();
      const facts = (audit.entries as Array<{ entityId: string; comment: string }>).filter(
        (entry) => entry.entityId === staffLot,
      );
      expect(facts).toHaveLength(1); // повтор не добавил вторую запись
      expect(facts[0]!.comment).toContain(nickname(memberUser));
      // открытая карточка рядового получила подтверждение по realtime, без перезагрузки
      await expect(memberCard.getByText(/Выдача подтверждена — /)).toBeVisible({
        timeout: 15_000,
      });
      await expect(memberCard.getByText('Завершён', { exact: true })).toBeVisible();

      // ── Второй лот: выдачу отмечает Глава из открытой карточки ──
      const leaderPage = await leader.newPage();
      await leaderPage.goto('/auction');
      await leaderPage.getByRole('tab', { name: 'Завершённые' }).click();
      await leaderPage
        .getByRole('group', { name: `Лот ${cardItem}`, exact: true })
        .getByRole('button', { name: 'Открыть' })
        .click();
      const leaderCard = leaderPage.getByRole('dialog', { name: `Лот: ${cardItem}` });
      const cardHandoff = leaderCard.getByRole('button', { name: 'Отметить выдачу' });
      await expect(cardHandoff).toBeVisible({ timeout: 15_000 });
      if (process.env.CAPTURE_SCREENSHOTS) await leaderPage.screenshot({ path: shot('lot-card') });
      await cardHandoff.click();
      const leaderConfirm = leaderPage.getByRole('dialog', {
        name: `Отметить выдачу: ${cardItem}`,
      });
      if (isMobile) {
        expect(
          await leaderPage.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        expect(await leaderConfirm.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(
          true,
        );
      }
      await leaderConfirm.getByRole('button', { name: 'Отметить выдачу' }).click();
      // карточка обновлена после ответа: итог, автор и время, кнопки выдачи нет
      await expect(leaderCard.getByText(/Выдача отмечена: предмет получил/)).toBeVisible();
      await expect(leaderCard.getByText(/Выдача подтверждена — /)).toBeVisible();
      await expect(leaderCard.getByText('Завершён', { exact: true })).toBeVisible();
      await expect(leaderCard.getByRole('button', { name: 'Отметить выдачу' })).toHaveCount(0);
      expect(await finishedRow(cardLot)).toMatchObject({
        status: 'CLOSED',
        winner: { handedOffBy: nickname(leaderUser) },
      });
    } finally {
      // Ожидающий и завершённый лоты отменить нельзя (409) — чистим только действующие.
      for (const lotId of cancellable) {
        const cleanup = await leader.request.post(`/api/auctions/${lotId}/cancel`, {
          data: { comment: 'Завершение браузерной проверки' },
        });
        expect([200, 201, 409]).toContain(cleanup.status());
      }
      await leader.close();
      await officer.close();
    }
  },
);

test('Глава перезапускает и отменяет лот ивента из панели лута; у РЛ этих действий нет (#386)', async ({
  browser,
}) => {
  const leader = await browser.newContext({ baseURL: 'http://localhost:3090' });
  const raidLead = await browser.newContext({ baseURL: 'http://localhost:3090' });
  const itemName = `Щит перезапуска ${Date.now()}`;
  let eventId: string | undefined;
  let lotId: string | undefined;
  try {
    const enter = async (who: typeof leader, username: string) => {
      await who.request.post('/api/auth/test-login', { data: { username } });
      const { user } = await (await who.request.get('/api/auth/me')).json();
      return user.memberId as string;
    };
    const raidLeadId = await enter(raidLead, 'test-officer');
    await enter(leader, 'test-leader');
    const types = await (await leader.request.get('/api/event-types')).json();
    const created = await leader.request.post('/api/events', {
      data: {
        name: `Осада перезапуска ${Date.now()}`,
        eventTypeId: types[0].id,
        mode: 'PVE',
        startsAt: new Date(Date.now() + 3_600_000).toISOString(),
        endsAt: new Date(Date.now() + 7_200_000).toISOString(),
        raidLeadId,
        dkpReward: 10,
      },
    });
    expect(created.ok()).toBe(true);
    eventId = (await created.json()).id;
    const item = await leader.request.post('/api/items', {
      data: { name: itemName, targetRoles: ['ALL'], defaultStartPrice: 5 },
    });
    const drop = await leader.request.post(`/api/events/${eventId}/loot/drops`, {
      data: { itemId: (await item.json()).id },
    });
    const dropId = (await drop.json()).id as string;
    const lot = await leader.request.post(`/api/events/${eventId}/loot/drops/${dropId}/lot`, {
      data: {
        startPrice: 5,
        step: 5,
        timerKind: 'OPENING',
        durationValue: 1,
        durationUnit: 'DAYS',
        antiSnipeSec: 600,
      },
    });
    expect(lot.ok()).toBe(true);
    lotId = (await lot.json()).id;
    const endsAtOfLot = async () => {
      const rows = await (await leader.request.get(`/api/events/${eventId}/loot`)).json();
      return new Date(
        (rows as Array<{ id: string; lot: { endsAt: string } | null }>).find(
          (row) => row.id === dropId,
        )!.lot!.endsAt,
      ).getTime();
    };
    const endsBefore = await endsAtOfLot();

    // РЛ ивента: перезапуск и отмена закрыты на API — прежнее право отмены отозвано (#386).
    for (const action of ['restart', 'cancel']) {
      const denied = await raidLead.request.post(`/api/auctions/${lotId}/${action}`, {
        data: { comment: 'попытка РЛ ивента' },
      });
      expect(denied.status()).toBe(403);
    }
    // …и в панели лута у него осталось только продление.
    const raidLeadPage = await raidLead.newPage();
    await raidLeadPage.goto(`/schedule/${eventId}/conduct`);
    const raidLeadPanel = raidLeadPage.locator('section', {
      has: raidLeadPage.getByText('Дроп и лоты'),
    });
    await expect(raidLeadPanel.getByRole('button', { name: 'Продлить…' })).toBeVisible();
    await expect(raidLeadPanel.getByRole('button', { name: 'Начать заново…' })).toHaveCount(0);
    await expect(raidLeadPanel.getByRole('button', { name: 'Отменить…' })).toHaveCount(0);

    // Глава: перезапуск из панели — с причиной, длинный лот отсчитан заново.
    const page = await leader.newPage();
    await page.goto(`/schedule/${eventId}/conduct`);
    const panel = page.locator('section', { has: page.getByText('Дроп и лоты') });
    await panel.getByRole('button', { name: 'Начать заново…' }).click();
    const restart = page.getByRole('dialog', { name: `Начать лот заново: ${itemName}` });
    await restart.getByLabel('Причина (попадёт в аудит)').fill('переигрываем торги');
    await restart.getByRole('button', { name: 'Начать заново' }).click();
    await expect(
      panel.getByText(
        'Торги начаты заново: ставки прежнего раунда сняты, замороженные очки возвращены.',
      ),
    ).toBeVisible();
    const endsAfter = await endsAtOfLot();
    expect(endsAfter).toBeGreaterThan(endsBefore);
    // исходные сутки — от перезапуска, а не от создания лота
    expect(endsAfter - Date.now()).toBeGreaterThan(23 * 3_600_000);
    // панель перечитана: лот снова «Открыт», действия снова доступны
    await expect(panel.getByText('Открыт', { exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Отменить…' })).toBeEnabled();

    // Отмена из панели — лот уходит в «Отменённые», остаётся только просмотр.
    await panel.getByRole('button', { name: 'Отменить…' }).click();
    const cancel = page.getByRole('dialog', { name: `Отменить лот: ${itemName}` });
    await cancel.getByLabel('Причина (попадёт в аудит)').fill('остановили торги');
    await cancel.getByRole('button', { name: 'Отменить лот' }).click();
    await expect(panel.getByText('Лот отменён: заморозки сняты, списаний нет.')).toBeVisible();
    await expect(panel.getByText('Отменён', { exact: true })).toBeVisible();
    await expect(panel.getByText('Только просмотр')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Начать заново…' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Отменить…' })).toHaveCount(0);
    lotId = undefined; // лот уже отменён — в finally нечего подчищать
  } finally {
    // Уборка не должна заслонять настоящую ошибку: 409 — лот уже отменён.
    if (lotId) {
      const cleanup = await leader.request.post(`/api/auctions/${lotId}/cancel`, {
        data: { comment: 'Завершение браузерной проверки' },
      });
      expect([200, 201, 409]).toContain(cleanup.status());
    }
    if (eventId) {
      // ивент без истории удаляется; иначе (лот ссылается на него) — отменяется
      const removed = await leader.request.delete(`/api/events/${eventId}`);
      if (![200, 204].includes(removed.status()))
        await leader.request.post(`/api/events/${eventId}/status`, {
          data: { status: 'CANCELLED' },
        });
    }
    await leader.close();
    await raidLead.close();
  }
});

test(
  'отсутствие можно подать и отменить на узком экране',
  { tag: '@mobile' },
  async ({ page, context, isMobile }) => {
    test.skip(!isMobile, 'Проверяется мобильная прокрутка таблицы');
    expect(
      (
        await context.request.post('/api/auth/test-login', { data: { username: 'test-member' } })
      ).ok(),
    ).toBe(true);
    expect((await context.request.get('/api/auth/me')).ok()).toBe(true);

    const reason = `Мобильная проверка отсутствия ${Date.now()}`;
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await page.goto('/absences');
    await expect(page.getByLabel('Режим')).toHaveCSS('font-size', '16px');
    await page.getByLabel('С', { exact: true }).fill(tomorrow);
    await page.getByLabel('Причина (видна вам и руководству)').fill(reason);
    await page.getByRole('button', { name: 'Подать', exact: true }).tap();
    await expect(page.getByText('Заявка подана')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const row = page.getByRole('row').filter({ hasText: reason });
    await row.getByRole('button', { name: 'Отменить', exact: true }).tap();
    await expect(page.getByText('Заявка отменена')).toBeVisible();
    await expect(row).toHaveCount(0);
  },
);

test(
  'вкладки аукциона: два уровня, клавиатура, уменьшенное движение и ширина экрана (#387)',
  { tag: '@mobile' },
  async ({ browser, context, page, isMobile }) => {
    /** Все пункты списка видны в ширину окна, страница не прокручивается вбок. */
    const fitsViewport = async (target: Page, list: Locator) => {
      const width = target.viewportSize()!.width;
      const boxes = await list
        .getByRole('tab')
        .evaluateAll((tabs) => tabs.map((tab) => tab.getBoundingClientRect().toJSON()));
      expect(boxes.length).toBeGreaterThan(0);
      for (const box of boxes) {
        expect(box.left, 'пункт начинается в пределах экрана').toBeGreaterThanOrEqual(0);
        expect(box.right, 'пункт заканчивается в пределах экрана').toBeLessThanOrEqual(width);
      }
      expect(await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    };
    /** Тень вкладки после окончания её CSS-переходов: у пункта в фокусе с клавиатуры она своя. */
    const settledShadow = (tab: Locator) =>
      tab.evaluate(async (node) => {
        // Ждём только переходы самой вкладки; отменённый переход даёт отказ —
        // это не ошибка, читаем итоговую тень.
        await Promise.allSettled(node.getAnimations().map((animation) => animation.finished));
        return getComputedStyle(node).boxShadow;
      });

    expect(
      (
        await context.request.post('/api/auth/test-login', { data: { username: 'test-member' } })
      ).ok(),
    ).toBe(true);
    const { user: me } = await (await context.request.get('/api/auth/me')).json();
    await page.goto('/auction');

    // Верхний уровень: «Лоты / Лут-лог / Справочник предметов» — один список.
    const sections = page.getByRole('tablist', { name: 'Разделы аукциона' });
    const lotsTab = sections.getByRole('tab', { name: 'Лоты' });
    await expect(sections.getByRole('tab')).toHaveCount(3);
    await expect(lotsTab).toHaveAttribute('aria-selected', 'true');
    // Внутри панели «Лоты» состояния лотов — свой список, отдельный от первого.
    const statuses = page
      .getByRole('tabpanel', { name: 'Лоты', exact: true })
      .getByRole('tablist', { name: 'Состояния лотов' });
    await expect(statuses.getByRole('tab')).toHaveCount(3);
    await expect(statuses.getByRole('tab', { name: 'Открытые' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    // Рядовой не может открыть форму или вызвать её API напрямую.
    await expect(page.getByRole('button', { name: 'Создать лот' })).toHaveCount(0);
    expect((await context.request.get('/api/auctions/lot-defaults/unknown')).status()).toBe(403);
    expect((await context.request.post('/api/auctions', { data: {} })).status()).toBe(403);
    await fitsViewport(page, sections);
    await fitsViewport(page, statuses);

    // Клавиатура: стрелка выбирает соседнюю вкладку и переводит фокус.
    await lotsTab.focus();
    await page.keyboard.press('ArrowRight');
    const logTab = sections.getByRole('tab', { name: 'Лут-лог' });
    await expect(logTab).toBeFocused();
    await expect(logTab).toHaveAttribute('aria-selected', 'true');
    await expect(
      page
        .getByRole('tabpanel', { name: 'Лут-лог', exact: true })
        .getByRole('heading', { name: 'Лут-лог' }),
    ).toBeVisible();
    expect(await logTab.evaluate((node) => node.matches(':focus-visible'))).toBe(true);

    // Подсветка переходит коротким плавным переходом, а при системной настройке
    // уменьшенного движения — без анимации.
    const transition = () =>
      logTab.evaluate((node) => {
        const style = getComputedStyle(node);
        return `${style.transitionProperty} ${style.transitionDuration}`;
      });
    expect(await transition()).toBe('all 0.2s');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await transition()).toBe('none 0.2s');
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // Переключение вкладок показывает соответствующий список.
    await sections.getByRole('tab', { name: 'Справочник предметов' }).click();
    await expect(
      page
        .getByRole('tabpanel', { name: 'Справочник предметов', exact: true })
        .getByRole('columnheader', { name: 'Название' }),
    ).toBeVisible();
    await fitsViewport(page, sections);
    await lotsTab.click();
    await expect(statuses).toBeVisible();

    // Переход из профиля: ?loot-member открывает лут-лог с фильтром по игроку.
    await page.goto(`/auction?loot-member=${me.memberId}`);
    await expect(logTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByLabel('Фильтр по игроку')).toHaveValue(me.memberId);

    // Глава: создание лота — отдельная кнопка; второй уровень работает стрелками.
    const leader = await browser.newContext({
      baseURL: 'http://localhost:3090',
      viewport: page.viewportSize() ?? undefined,
    });
    try {
      expect(
        (
          await leader.request.post('/api/auth/test-login', {
            data: { username: 'test-leader' },
          })
        ).ok(),
      ).toBe(true);
      expect((await leader.request.get('/api/auth/me')).ok()).toBe(true);
      const leaderPage = await leader.newPage();
      await leaderPage.goto('/auction');
      const leaderSections = leaderPage.getByRole('tablist', { name: 'Разделы аукциона' });
      const leaderLotsTab = leaderSections.getByRole('tab', { name: 'Лоты' });
      const leaderStatuses = leaderPage.getByRole('tablist', { name: 'Состояния лотов' });
      await expect(leaderStatuses.getByRole('tab')).toHaveCount(3);
      await expect(leaderStatuses.getByRole('button')).toHaveCount(0);
      await expect(
        leaderPage.getByRole('tabpanel', { name: 'Лоты', exact: true }).getByRole('button', {
          name: 'Создать лот',
        }),
      ).toBeVisible();

      await leaderStatuses.getByRole('tab', { name: 'Открытые' }).focus();
      await leaderPage.keyboard.press('ArrowLeft');
      const cancelledTab = leaderStatuses.getByRole('tab', { name: 'Отменённые' });
      await expect(cancelledTab).toBeFocused();
      await expect(cancelledTab).toHaveAttribute('aria-selected', 'true');
      // верхний уровень при этом не меняется
      await expect(leaderLotsTab).toHaveAttribute('aria-selected', 'true');
      // фокус с клавиатуры виден: тень пункта в фокусе отличается от такой же
      // подсветки пункта без фокуса
      expect(await cancelledTab.evaluate((node) => node.matches(':focus-visible'))).toBe(true);
      expect(await settledShadow(cancelledTab)).not.toBe(await settledShadow(leaderLotsTab));
      await fitsViewport(leaderPage, leaderStatuses);
    } finally {
      await leader.close();
    }
  },
);
