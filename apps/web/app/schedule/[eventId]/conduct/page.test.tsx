import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('next/navigation', () => ({ useParams: () => ({ eventId: 'e-1' }) }));
vi.mock('../../../../lib/api', () => ({ api: vi.fn() }));
vi.mock('../../../../components/session-context', () => ({ useSession: vi.fn() }));
const { api } = await import('../../../../lib/api');
const { useSession } = await import('../../../../components/session-context');
const ConductPage = (await import('./page')).default;
const EVENT = {
  id: 'e-1',
  name: 'Сбор',
  eventTypeName: 'Гильдбосс',
  status: 'RUNNING',
  startsAt: '2026-03-03T17:00:00Z',
  dkpReward: 10,
  raidLeadId: 'm-rl',
  raidLeadName: 'РЛ',
  scope: 'GUILD',
  kpId: null,
  packId: null,
  scopeName: 'Вся гильдия',
};
const CHECKLIST = [
  {
    memberId: 'm-1',
    memberName: 'Первый',
    attendanceStatus: 'PRESENT',
    automaticStatus: 'PRESENT',
    statusIsManual: false,
    checkinStart: 'PASSED',
    checkinEnd: 'PASSED',
    dkpEarned: 10,
  },
  {
    memberId: 'm-2',
    memberName: 'Второй',
    attendanceStatus: 'NO_SHOW',
    automaticStatus: 'NO_SHOW',
    statusIsManual: false,
    checkinStart: 'PENDING',
    checkinEnd: 'PENDING',
    dkpEarned: 0,
  },
];
function session(memberId = 'm-rl', rank: 'MEMBER' | 'OFFICER' | null = 'MEMBER', isAdmin = false) {
  vi.mocked(useSession).mockReturnValue({
    user: {
      userId: 'u',
      username: 'User',
      memberId: isAdmin ? null : memberId,
      rank,
      isAdmin,
      blocked: false,
    },
    loading: false,
    reload: vi.fn(),
  });
}
let status: string;
let failSummary: boolean;
let failStatus: number | undefined;
let summaryRepeated: boolean;
/** Ответ `/checkin/code`: меняется, когда кнопка открывает окно. */
let codeView: {
  phase: string;
  windowState: string;
  code: string;
  windowOpensAt: string | null;
  windowClosesAt: string | null;
};
let statusFail: number | undefined;
let statusBodies: Array<{ status: string }>;
const NOT_LAUNCHED = {
  phase: 'START',
  windowState: 'NOT_OPEN_YET',
  code: '',
  windowOpensAt: null,
  windowClosesAt: null,
};
beforeEach(() => {
  vi.resetAllMocks();
  status = 'RUNNING';
  failSummary = false;
  failStatus = undefined;
  summaryRepeated = false;
  codeView = NOT_LAUNCHED;
  statusFail = undefined;
  statusBodies = [];
  session();
  vi.stubGlobal('crypto', { randomUUID: () => '00000000-0000-4000-8000-000000000001' });
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === '/events/e-1') return { ...EVENT, status };
    if (path === '/events/e-1/status') {
      if (statusFail) throw { status: statusFail };
      const body = JSON.parse(options!.body as string) as { status: string };
      statusBodies.push(body);
      status = body.status;
      // Сервер открывает окно кода той же транзакцией, что меняет статус.
      const ended = body.status === 'FINALIZING' || body.status === 'FINISHED';
      codeView = {
        phase: ended ? 'END' : 'START',
        windowState: 'ACTIVE',
        code: ended ? '777' : '482',
        windowOpensAt: '2026-03-03T16:45:00Z',
        windowClosesAt: '2026-03-03T16:48:00Z',
      };
      return { id: 'e-1', status };
    }
    if (path.endsWith('/conduct/checklist')) return CHECKLIST.map((row) => ({ ...row }));
    if (path.startsWith('/absences/for-event')) return [];
    if (path.endsWith('/checkin/code')) return { ...codeView };
    if (path.endsWith('/conduct/summary')) {
      const body = JSON.parse(options!.body as string) as { actions: unknown[] };
      // «Подвести итоги» завершает ивент в «Подведении итогов» (#399).
      const finishing = status === 'FINALIZING';
      if (failSummary) {
        // Потерянный ответ: запрос выполнен сервером, ответ не дошёл.
        if (finishing && !failStatus) status = 'FINISHED';
        if (failStatus) throw { status: failStatus };
        throw new Error('response lost');
      }
      if (finishing) status = 'FINISHED';
      return {
        ok: true,
        applied: body.actions.length,
        repeated: summaryRepeated,
        finished: finishing,
      };
    }
    throw new Error('unexpected path ' + path);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
async function prepareDkp() {
  fireEvent.click(await screen.findByRole('button', { name: 'ДКП: Второй' }));
  fireEvent.change(screen.getByLabelText('ДКП'), { target: { value: '-3' } });
  fireEvent.change(screen.getByLabelText('Обоснование'), {
    target: { value: 'Исправление ошибки' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'В черновик' }));
}
describe('«Начать ивент» и «Завершить ивент» (решение 23)', () => {
  const statusPosts = () =>
    vi.mocked(api).mock.calls.filter(([path]) => path === '/events/e-1/status');
  const confirm = (title: string, label: string) => {
    const dialog = screen.getByRole('dialog', { name: title });
    fireEvent.click(within(dialog).getByRole('button', { name: label }));
  };

  it('Офицер без назначения РЛ подтверждает начало ивента и видит стартовый код', async () => {
    session('other', 'OFFICER');
    status = 'PLANNED';
    render(<ConductPage />);
    expect(
      await screen.findByText(
        'Окно стартового кода откроется кнопкой «Начать ивент» — код появится здесь',
      ),
    ).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Завершить ивент' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Начать ивент' }));
    expect(screen.getByRole('dialog', { name: 'Начать ивент?' })).toBeDefined();
    expect(statusPosts()).toHaveLength(0);
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Начать ивент?' })).getByRole('button', {
        name: 'Отмена',
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(statusPosts()).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Начать ивент' }));
    confirm('Начать ивент?', 'Начать');

    expect(statusBodies).toEqual([{ status: 'RUNNING' }]);
    expect(await screen.findByText('Ивент начат — окно стартового кода открыто')).toBeDefined();
    expect(await screen.findByText('482')).toBeDefined();
    expect(screen.getByText(/· Идёт$/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Завершить ивент' })).toBeDefined();
  });

  it('«Завершить ивент» просит подтверждение; рейд окончен — финальный код виден, ивент ждёт итогов', async () => {
    render(<ConductPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Завершить ивент' }));
    expect(statusPosts()).toHaveLength(0);
    expect(screen.getByRole('dialog', { name: 'Завершить ивент?' })).toBeDefined();
    confirm('Завершить ивент?', 'Завершить');

    // Обязательный ивент не завершается кнопкой: он переходит в «Подведение итогов» (#399).
    expect(statusBodies).toEqual([{ status: 'FINALIZING' }]);
    expect(
      await screen.findByText('Окно финального кода открыто. Проверьте отметки и подведите итоги.'),
    ).toBeDefined();
    // Финальное окно действует ещё windowSec после окончания рейда — код остаётся на странице.
    expect(await screen.findByText('777')).toBeDefined();
    expect(screen.getByText('Код чек-ина (финал) — назовите в голосовом чате')).toBeDefined();
    expect(screen.getByText(/· Подведение итогов$/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Завершить ивент' })).toBeNull();
    expect(screen.getByText(/Ивент станет «Завершён» только после этого/)).toBeDefined();
  });

  it('действие уже выполнено другим управляющим (409) — пояснение и статус сервера', async () => {
    status = 'PLANNED';
    statusFail = 409;
    render(<ConductPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Начать ивент' }));
    confirm('Начать ивент?', 'Начать');

    expect(
      await screen.findByText('Действие уже выполнено — статус ивента изменился.'),
    ).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    // Статус перечитывается и при сбое: ответ мог потеряться после выполнения.
    expect(
      vi.mocked(api).mock.calls.filter(([path]) => path === '/events/e-1').length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('button', { name: 'Начать ивент' })).toBeDefined();
  });

  it('рядовой без назначения не видит кнопок запуска и завершения', async () => {
    session('other', 'MEMBER');
    render(<ConductPage />);
    await screen.findByText('Чек-лист участников');
    expect(screen.queryByRole('button', { name: 'Завершить ивент' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Начать ивент' })).toBeNull();
    expect(screen.queryByText(/Управление ивентом/)).toBeNull();
  });
});

describe('Итоги ивента', () => {
  it('Офицер без назначения РЛ готовит изменения локально и применяет их общей кнопкой', async () => {
    session('other', 'OFFICER');
    render(<ConductPage />);
    await prepareDkp();
    expect(vi.mocked(api).mock.calls.some(([, o]) => o?.method === 'POST')).toBe(false);
    expect(screen.getByText(/Второй: ДКП -3/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Подвести итоги' }));
    await screen.findByText(/Итоги сохранены. Корректировок: 1/);
    const call = vi.mocked(api).mock.calls.find(([path]) => path.endsWith('/conduct/summary'))!;
    expect(JSON.parse(call[1]!.body as string)).toEqual({
      requestId: '00000000-0000-4000-8000-000000000001',
      actions: [{ kind: 'DKP', memberId: 'm-2', amount: -3, comment: 'Исправление ошибки' }],
    });
    expect(screen.getByText('Корректировок пока нет')).toBeDefined();
  });
  it('потерянный ответ сохраняет пакет и повторяет тот же requestId и payload', async () => {
    failSummary = true;
    render(<ConductPage />);
    await prepareDkp();
    fireEvent.click(screen.getByRole('button', { name: 'Подвести итоги' }));
    await screen.findByText(/Результат не подтверждён/);
    expect(
      (screen.getByRole('button', { name: 'ДКП: Второй' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    failSummary = false;
    fireEvent.click(screen.getByRole('button', { name: 'Повторить применение' }));
    await screen.findByText(/Итоги сохранены/);
    const requests = vi.mocked(api).mock.calls.filter(([p]) => p.endsWith('/conduct/summary'));
    expect(requests).toHaveLength(2);
    expect(requests[0]![1]!.body).toBe(requests[1]![1]!.body);
  });
  it('рядовой без назначения РЛ видит только чтение', async () => {
    session('other', 'MEMBER');
    render(<ConductPage />);
    await screen.findByText('Чек-лист участников');
    expect(screen.queryByRole('button', { name: 'ДКП: Второй' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Подвести итоги' })).toBeNull();
  });
  it('завершённый ивент допускает пакетные корректировки, отменённый скрывает их', async () => {
    status = 'FINISHED';
    render(<ConductPage />);
    await screen.findByRole('button', { name: 'ДКП: Второй' });
    expect(screen.queryByRole('button', { name: 'Завершить ивент' })).toBeNull();
    // Без корректировок завершённому ивенту нечего применять.
    expect(
      (screen.getByRole('button', { name: 'Подвести итоги' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    cleanup();
    status = 'CANCELLED';
    render(<ConductPage />);
    await screen.findByText('Ивент отменён — только просмотр.');
    expect(screen.queryByRole('button', { name: 'ДКП: Второй' })).toBeNull();
  });

  describe('«Подведение итогов» (#399): итоги подтверждаются кнопкой «Подвести итоги»', () => {
    const applyButton = () =>
      screen.getByRole('button', { name: 'Подвести итоги' }) as HTMLButtonElement;

    it('без корректировок кнопка доступна и завершает ивент пустым пакетом', async () => {
      status = 'FINALIZING';
      render(<ConductPage />);
      await screen.findByText('Чек-лист участников');
      expect(screen.getByText(/· Подведение итогов$/)).toBeDefined();
      expect(screen.queryByRole('button', { name: 'Завершить ивент' })).toBeNull();
      expect(applyButton().disabled).toBe(false);
      expect(
        screen.getByText(/Корректировок нет — итоги будут подтверждены как есть/),
      ).toBeDefined();

      fireEvent.click(applyButton());

      await screen.findByText('Итоги подведены — ивент завершён. Корректировок: 0.');
      const call = vi.mocked(api).mock.calls.find(([path]) => path.endsWith('/conduct/summary'))!;
      expect(JSON.parse(call[1]!.body as string)).toEqual({
        requestId: '00000000-0000-4000-8000-000000000001',
        actions: [],
      });
      expect(await screen.findByText(/· Завершён$/)).toBeDefined();
      // Итоги подведены: без новых корректировок применять больше нечего.
      await waitFor(() => expect(applyButton().disabled).toBe(true));
    });

    it('с корректировками применяет их и завершает ивент тем же запросом', async () => {
      status = 'FINALIZING';
      render(<ConductPage />);
      await prepareDkp();
      fireEvent.click(applyButton());
      await screen.findByText('Итоги подведены — ивент завершён. Корректировок: 1.');
      expect(await screen.findByText(/· Завершён$/)).toBeDefined();
    });

    it('при ошибке сохранения ивент остаётся в «Подведении итогов», кнопка доступна', async () => {
      status = 'FINALIZING';
      failSummary = true;
      failStatus = 409;
      render(<ConductPage />);
      await screen.findByText('Чек-лист участников');
      fireEvent.click(applyButton());
      await screen.findByText(/Запрос отклонён/);
      expect(await screen.findByText(/· Подведение итогов$/)).toBeDefined();
      await waitFor(() => expect(applyButton().disabled).toBe(false));
    });

    it('после потери ответа повторяет пустой пакет тем же requestId и завершает ивент', async () => {
      status = 'FINALIZING';
      failSummary = true;
      render(<ConductPage />);
      await screen.findByText('Чек-лист участников');
      fireEvent.click(applyButton());
      await screen.findByText(/Результат не подтверждён/);
      failSummary = false;
      summaryRepeated = true;
      fireEvent.click(screen.getByRole('button', { name: 'Повторить применение' }));
      await screen.findByText(/повтор запроса без новых начислений/);
      expect(await screen.findByText(/· Завершён$/)).toBeDefined();
      const requests = vi.mocked(api).mock.calls.filter(([p]) => p.endsWith('/conduct/summary'));
      expect(requests).toHaveLength(2);
      expect(requests[0]![1]!.body).toBe(requests[1]![1]!.body);
    });

    it('рядовой без назначения РЛ не видит кнопки подведения итогов', async () => {
      status = 'FINALIZING';
      session('other', 'MEMBER');
      render(<ConductPage />);
      await screen.findByText('Чек-лист участников');
      expect(screen.queryByRole('button', { name: 'Подвести итоги' })).toBeNull();
    });
  });
  it('резервный админ без Member загружает список и может подготовить пакет', async () => {
    session('', null, true);
    render(<ConductPage />);
    await screen.findByRole('button', { name: 'ДКП: Второй' });
  });
  it('код имеет предварительный статус, до применения запросов нет; черновик можно убрать', async () => {
    render(<ConductPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить код: Второй' }));
    fireEvent.change(screen.getByLabelText('Обоснование'), { target: { value: 'Был на старте' } });
    fireEvent.click(screen.getByRole('button', { name: 'В черновик' }));
    expect(screen.getByText('После применения: Ушёл раньше')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Убрать корректировку 1' }));
    expect(screen.queryByText('После применения: Ушёл раньше')).toBeNull();
    expect(vi.mocked(api).mock.calls.some(([, o]) => o?.method === 'POST')).toBe(false);
  });
  it('на HTTP по LAN генерирует UUID без crypto.randomUUID', async () => {
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(7) });
    render(<ConductPage />);
    await prepareDkp();
    fireEvent.click(screen.getByRole('button', { name: 'Подвести итоги' }));
    await screen.findByText(/Итоги сохранены/);
    const call = vi.mocked(api).mock.calls.find(([p]) => p.endsWith('/conduct/summary'))!;
    expect(JSON.parse(call[1]!.body as string).requestId).toBe(
      '07070707-0707-4707-8707-070707070707',
    );
  });
  it('готовит обе фазы одним действием и показывает статус «Участвовал»', async () => {
    render(<ConductPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить код: Второй' }));
    fireEvent.change(screen.getByLabelText('Код'), { target: { value: 'BOTH' } });
    fireEvent.change(screen.getByLabelText('Обоснование'), { target: { value: 'Был весь рейд' } });
    fireEvent.click(screen.getByRole('button', { name: 'В черновик' }));
    expect(screen.getByText('После применения: Участвовал')).toBeDefined();
    expect(screen.getByText('Подготовленные корректировки (1)')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Подвести итоги' }));
    await screen.findByText(/Итоги сохранены/);
    const call = vi.mocked(api).mock.calls.find(([p]) => p.endsWith('/conduct/summary'))!;
    expect(JSON.parse(call[1]!.body as string).actions).toEqual([
      { kind: 'CHECKIN', memberId: 'm-2', phase: 'BOTH', comment: 'Был весь рейд' },
    ]);
  });
  it('показывает новый статус перед снятием стартовой отметки с обоснованием', async () => {
    render(<ConductPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Снять отметку чек-ина: Первый' }));
    fireEvent.change(screen.getByLabelText('Обоснование'), {
      target: { value: 'Код ввели ошибочно' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'В черновик' }));
    expect(screen.getByText('После применения: Опоздал')).toBeDefined();
    expect(vi.mocked(api).mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Подвести итоги' }));
    await screen.findByText(/Итоги сохранены/);
    const call = vi.mocked(api).mock.calls.find(([p]) => p.endsWith('/conduct/summary'))!;
    expect(JSON.parse(call[1]!.body as string).actions).toEqual([
      { kind: 'REVOKE_CHECKIN', memberId: 'm-1', phase: 'START', comment: 'Код ввели ошибочно' },
    ]);
  });
  it('отклонённый первый пакет сохраняет черновик и разрешает исправление', async () => {
    failSummary = true;
    failStatus = 409;
    render(<ConductPage />);
    await prepareDkp();
    fireEvent.click(screen.getByRole('button', { name: 'Подвести итоги' }));
    await screen.findByText(/Запрос отклонён: данные изменились/);
    expect(
      (screen.getByRole('button', { name: 'ДКП: Второй' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Убрать корректировку 1' }));
    expect(screen.getByText('Корректировок пока нет')).toBeDefined();
  });
  it('после неизвестного результата отказ в доступе не разблокирует пакет под новым ID', async () => {
    failSummary = true;
    render(<ConductPage />);
    await prepareDkp();
    fireEvent.click(screen.getByRole('button', { name: 'Подвести итоги' }));
    await screen.findByText(/Результат не подтверждён/);
    failStatus = 403;
    fireEvent.click(screen.getByRole('button', { name: 'Повторить применение' }));
    await waitFor(() =>
      expect(
        vi.mocked(api).mock.calls.filter(([p]) => p.endsWith('/conduct/summary')),
      ).toHaveLength(2),
    );
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Повторить применение' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    expect(
      (screen.getByRole('button', { name: 'ДКП: Второй' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
  it('уважительная причина попадает в пакет с обязательным текстом и предварительным статусом', async () => {
    status = 'FINISHED';
    render(<ConductPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Уважительная причина: Второй' }));
    fireEvent.change(screen.getByLabelText('Причина'), {
      target: { value: 'Работа в ночную смену' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'В черновик' }));
    expect(screen.getByText('После применения: Отсутствовал по ув. причине')).toBeDefined();
    expect(vi.mocked(api).mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Подвести итоги' }));
    await screen.findByText(/Итоги сохранены/);
    const call = vi.mocked(api).mock.calls.find(([p]) => p.endsWith('/conduct/summary'))!;
    expect(JSON.parse(call[1]!.body as string).actions).toEqual([
      { kind: 'EXCUSE', memberId: 'm-2', reason: 'Работа в ночную смену' },
    ]);
  });
  it('после потери ответа можно подтвердить прежний пакет даже если ивент уже отменили', async () => {
    failSummary = true;
    render(<ConductPage />);
    await prepareDkp();
    fireEvent.click(screen.getByRole('button', { name: 'Подвести итоги' }));
    await screen.findByText(/Результат не подтверждён/);
    status = 'CANCELLED';
    fireEvent.click(screen.getByRole('button', { name: 'Обновить список' }));
    await screen.findByText('Ивент отменён — только просмотр.');
    failSummary = false;
    summaryRepeated = true;
    fireEvent.click(screen.getByRole('button', { name: 'Повторить применение' }));
    await screen.findByText(/повтор запроса без новых начислений/);
    const calls = vi.mocked(api).mock.calls.filter(([p]) => p.endsWith('/conduct/summary'));
    expect(calls).toHaveLength(2);
    expect(calls[0]![1]!.body).toBe(calls[1]![1]!.body);
    expect(screen.queryByRole('button', { name: 'ДКП: Второй' })).toBeNull();
  });
});

// Второй сценарий открывает 21 окно корректировки: под нагрузкой полного прогона
// (все пакеты параллельно) он дольше обычных 5 секунд.
describe('страницы чек-листа и черновика корректировок (#389)', { timeout: 30_000 }, () => {
  const NAV = 'Страницы: Чек-лист участников';
  const DRAFT = 'Страницы: Подготовленные корректировки';
  const row = (index: number) => ({
    memberId: `m-${index}`,
    memberName: `Игрок ${String(index).padStart(2, '0')}`,
    attendanceStatus: 'PRESENT',
    automaticStatus: 'PRESENT',
    statusIsManual: false,
    checkinStart: 'PASSED',
    checkinEnd: 'PASSED',
    dkpEarned: 10,
  });
  function mockChecklist(rows: ReturnType<typeof row>[]) {
    const base = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path, options) =>
      path.endsWith('/conduct/checklist') ? rows : base(path, options),
    );
  }
  /** Корректировка ДКП через окно: сумма и обоснование → «В черновик». */
  async function addDkp(name: string, amount: string) {
    fireEvent.click(await screen.findByRole('button', { name: `ДКП: ${name}` }));
    fireEvent.change(screen.getByLabelText('ДКП'), { target: { value: amount } });
    fireEvent.change(screen.getByLabelText('Обоснование'), { target: { value: 'Помощь рейду' } });
    fireEvent.click(screen.getByRole('button', { name: 'В черновик' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }

  it('чек-лист листается; сводка — по всему списку, черновик не зависит от страницы таблицы', async () => {
    mockChecklist(Array.from({ length: 45 }, (_, index) => row(index)));
    render(<ConductPage />);

    const nav = await screen.findByRole('navigation', { name: NAV });
    expect(nav.textContent).toContain('1–20 из 45 · Страница 1 из 3');
    expect(screen.getByText('Игрок 00')).toBeDefined();
    expect(screen.queryByText('Игрок 20')).toBeNull();
    expect(screen.getByText(/45 участвовали/)).toBeDefined();
    expect(within(nav).getByRole('button', { name: 'Назад' })).toHaveProperty('disabled', true);

    await addDkp('Игрок 00', '5');
    expect(screen.getByText('Подготовленные корректировки (1)')).toBeDefined();
    expect(screen.getByText('Игрок 00: ДКП +5 — Помощь рейду')).toBeDefined();

    fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
    fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));

    expect(await screen.findByText('Игрок 44')).toBeDefined();
    expect(screen.queryByText('Игрок 00')).toBeNull();
    expect(nav.textContent).toContain('41–45 из 45 · Страница 3 из 3');
    expect(within(nav).getByRole('button', { name: 'Далее' })).toHaveProperty('disabled', true);
    // черновик пережил смену страницы таблицы
    expect(screen.getByText('Подготовленные корректировки (1)')).toBeDefined();

    await addDkp('Игрок 44', '3');
    expect(screen.getByText('Подготовленные корректировки (2)')).toBeDefined();
    expect(screen.getByText('Игрок 44: ДКП +3 — Помощь рейду')).toBeDefined();
    expect(vi.mocked(api).mock.calls.some(([, o]) => o?.method === 'POST')).toBe(false);
  });

  it('черновик листается; убирается строка по номеру в черновике, а не на странице', async () => {
    mockChecklist(Array.from({ length: 25 }, (_, index) => row(index)));
    render(<ConductPage />);
    await screen.findByRole('navigation', { name: NAV });

    for (let index = 0; index < 20; index += 1) {
      await addDkp(`Игрок ${String(index).padStart(2, '0')}`, '1');
    }
    fireEvent.click(
      within(screen.getByRole('navigation', { name: NAV })).getByRole('button', {
        name: 'Далее',
      }),
    );
    await screen.findByText('Игрок 20');
    await addDkp('Игрок 20', '2');

    const nav = await screen.findByRole('navigation', { name: DRAFT });
    expect(nav.textContent).toContain('1–20 из 21 · Страница 1 из 2');
    fireEvent.click(within(nav).getByRole('button', { name: 'Далее' }));
    expect(nav.textContent).toContain('21–21 из 21 · Страница 2 из 2');
    expect(screen.getByText('Игрок 20: ДКП +2 — Помощь рейду')).toBeDefined();
    expect(screen.queryByText('Игрок 00: ДКП +1 — Помощь рейду')).toBeNull();

    // на второй странице одна строка — после уборки остаётся первая
    fireEvent.click(screen.getByRole('button', { name: 'Убрать корректировку 21' }));

    expect(screen.queryByText('Игрок 20: ДКП +2 — Помощь рейду')).toBeNull();
    expect(screen.getByText('Подготовленные корректировки (20)')).toBeDefined();
    expect(screen.getByText('Игрок 00: ДКП +1 — Помощь рейду')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Убрать корректировку 20' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Убрать корректировку 21' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: DRAFT })).toBeNull();
  });
});

it('добровольный ивент: страница проведения недоступна, чек-лист не запрашивается (#354)', async () => {
  session();
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === '/events/e-1') return { ...EVENT, participation: 'VOLUNTARY' };
    throw new Error(`unexpected path ${String(path)}`);
  });
  render(<ConductPage />);
  expect(await screen.findByText(/нет проведения/)).toBeDefined();
  expect(api).toHaveBeenCalledTimes(1);
});
