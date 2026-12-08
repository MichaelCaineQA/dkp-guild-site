import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CreateLotDialog } from './create-lot-dialog';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({ api: vi.fn() }));

const ITEMS = [
  {
    id: 'i-1',
    name: 'Клинок рассвета',
    rarity: 'Эпический',
    slot: 'Оружие',
    targetRoles: ['DPS', 'TANK'],
    defaultStartPrice: 120,
    lotsCount: 0,
  },
];

const DEFAULTS = {
  startPrice: 120,
  step: 1,
  markupPct: 50,
  live: {
    durationValue: 1,
    durationUnit: 'MINUTES',
    antiSnipeSec: 30,
    antiSnipeExtendSec: 30,
    noBidTimeoutSec: 120,
  },
  long: { durationValue: 2, durationUnit: 'DAYS', antiSnipeSec: 600, antiSnipeExtendSec: 600 },
};

let posted: { path: string; body: unknown } | null = null;

function mockApi(opts: { fail?: boolean } = {}) {
  posted = null;
  vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/items/options') return ITEMS;
    if (path === '/auctions/lot-defaults/i-1') return DEFAULTS;
    if (path === '/auctions' && init?.method === 'POST') {
      if (opts.fail)
        throw Object.assign(new Error('nope'), {
          status: 400,
          body: { message: 'Предмет не найден' },
        });
      posted = { path, body: JSON.parse(String(init.body)) };
      return { id: 'a-9', status: 'OPEN' };
    }
    throw new Error(`unexpected ${path}`);
  });
}

/**
 * Гонка медленного CI (#116): поля формы — только после подстановки дефолтов.
 */
async function formReady() {
  await waitFor(() =>
    expect((screen.getByLabelText('Стартовая цена') as HTMLInputElement).value).toBe('120'),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
});
afterEach(cleanup);

/**
 * Открывает пикер и выбирает предмет кликом по опции.
 * Урок #116: опцию ждём — менять выбор до загрузки справочника нельзя.
 */
async function pickItemFromPicker() {
  fireEvent.focus(screen.getByLabelText('Предмет из справочника'));
  fireEvent.click(await screen.findByRole('option', { name: /Клинок рассвета/ }));
}

it('создаёт длинный лот по умолчанию: предмет из справочника, дефолты, POST /auctions', async () => {
  mockApi();
  const onCreated = vi.fn();
  render(<CreateLotDialog onClose={() => undefined} onCreated={onCreated} />);

  await pickItemFromPicker();
  await formReady();
  // дефолт для хранилища — длинный лот в днях
  expect((screen.getByLabelText('Тип таймера') as HTMLSelectElement).value).toBe('OPENING');

  fireEvent.click(screen.getByRole('button', { name: 'Создать лот' }));
  await waitFor(() => expect(posted).not.toBeNull());
  expect(posted!.body).toMatchObject({
    itemId: 'i-1',
    startPrice: 120,
    step: 1,
    timerKind: 'OPENING',
    durationValue: 2,
    durationUnit: 'DAYS',
    antiSnipeSec: 600,
  });
  expect(onCreated).toHaveBeenCalled();
});

it('переключение на живую раздачу подставляет live-дефолты и тайм-аут', async () => {
  mockApi();
  render(<CreateLotDialog onClose={() => undefined} onCreated={() => undefined} />);
  await pickItemFromPicker();
  await formReady();

  fireEvent.change(screen.getByLabelText('Тип таймера'), { target: { value: 'FIRST_BID' } });
  await waitFor(() =>
    expect((screen.getByLabelText('Тайм-аут без ставок, сек') as HTMLInputElement).value).toBe(
      '120',
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Создать лот' }));
  await waitFor(() => expect(posted).not.toBeNull());
  expect(posted!.body).toMatchObject({
    timerKind: 'FIRST_BID',
    durationValue: 1,
    durationUnit: 'MINUTES',
    noBidTimeoutSec: 120,
  });
});

it('ошибка сервера показывается в модалке, ввод не теряется', async () => {
  mockApi({ fail: true });
  render(<CreateLotDialog onClose={() => undefined} onCreated={() => undefined} />);
  await pickItemFromPicker();
  await formReady();

  fireEvent.change(screen.getByLabelText('Стартовая цена'), { target: { value: '250' } });
  fireEvent.click(screen.getByRole('button', { name: 'Создать лот' }));
  expect(await screen.findByText('Предмет не найден')).toBeDefined();
  expect((screen.getByLabelText('Стартовая цена') as HTMLInputElement).value).toBe('250');
});

it('без предмета создать нельзя: кнопка задизейблена', async () => {
  mockApi();
  render(<CreateLotDialog onClose={() => undefined} onCreated={() => undefined} />);
  await screen.findByLabelText('Предмет из справочника');
  expect((screen.getByRole('button', { name: 'Создать лот' }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

it('не предлагает слот «Плечи» при добавлении предмета к лоту', () => {
  mockApi();
  render(<CreateLotDialog onClose={() => undefined} onCreated={() => undefined} />);

  fireEvent.click(screen.getByRole('button', { name: 'Добавить новый предмет' }));

  expect(screen.queryByRole('option', { name: 'Плечи' })).toBeNull();
});

it.each(['Поножи', 'Прочее'])(
  'создаёт предмет со слотом «%s» и выбирает его для лота',
  async (slot) => {
    mockApi();
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/items' && init?.method === 'POST') return ITEMS[0];
      if (path === '/items/options') return [];
      if (path === '/auctions/lot-defaults/i-1') return DEFAULTS;
      throw new Error(`unexpected ${path}`);
    });
    render(<CreateLotDialog onClose={() => undefined} onCreated={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Добавить новый предмет' }));
    fireEvent.change(screen.getByLabelText('Название предмета'), {
      target: { value: 'Клинок рассвета' },
    });
    fireEvent.change(screen.getByLabelText('Слот'), { target: { value: slot } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить предмет' }));
    await formReady();
    expect(api).toHaveBeenCalledWith(
      '/items',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining(`"slot":${JSON.stringify(slot)}`),
      }),
    );
    expect(screen.getByText(/Выбрано:/).textContent).toContain('Клинок рассвета');
  },
);
