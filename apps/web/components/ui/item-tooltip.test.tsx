import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemTooltip, clearItemTooltipCache } from './item-tooltip';
import { api } from '../../lib/api';

vi.mock('../../lib/api', () => ({ api: vi.fn() }));

const DETAIL = {
  id: 'i-1',
  name: 'Дуга энтропии Каланты',
  rarity: 'Легендарный',
  slot: 'Оружие',
  isArchboss: true,
  targetRoles: ['ALL'],
  defaultStartPrice: null,
  lotsCount: 0,
  iconPath: '/tl-icons/Equip/Weapon/IT_P_Bow_00003.webp',
  tier: 'T1',
  tlStats: {
    requiredLevel: 50,
    baseStats: { attack_power_main_hand: 61, attack_range_main_hand: 1600 },
    baseStatsMax: { attack_power_main_hand: 85, attack_range_main_hand: 1600 },
    extraStats: { dex: 3, all_critical_attack: 200 },
    extraStatsMax: { dex: 9, all_critical_attack: 200 },
    enchantMaxLevel: 12,
    specialPerk: { name: 'Зов энтропии', iconPath: null, description: 'Навесная стрельба…' },
    setName: null,
    setBonuses: [],
  },
};

describe('ItemTooltip: тултип предмета при наведении', () => {
  beforeEach(() => {
    vi.mocked(api).mockReset();
    clearItemTooltipCache();
  });

  afterEach(() => cleanup());

  it('по наведению грузит карточку и показывает статы и перк', async () => {
    vi.mocked(api).mockResolvedValue(DETAIL);
    render(<ItemTooltip itemId="i-1">Дуга энтропии Каланты</ItemTooltip>);

    fireEvent.mouseEnter(screen.getByText('Дуга энтропии Каланты'));
    const tooltip = await screen.findByRole('tooltip', {}, { timeout: 1500 });
    expect(await screen.findByText('Сила атаки', {}, { timeout: 1500 })).toBeTruthy();

    expect(vi.mocked(api)).toHaveBeenCalledWith('/items/i-1');
    expect(tooltip.textContent).toContain('Легендарный · T1 · Оружие · Архибосс');
    expect(screen.getByText('Зов энтропии')).toBeTruthy();
    expect(screen.getByText('Радиус атаки')).toBeTruthy();
    // игровая единица: 1600 → «16 м»
    expect(screen.getByText('16 м')).toBeTruthy();
    // секция «Свойства»: атрибуты и крит. шанс из extraStats
    expect(screen.getByText(/Свойства/)).toBeTruthy();
    expect(screen.getByText(/без заточки \u2192 \+12/)).toBeTruthy();
    expect(screen.getByText('Ловкость')).toBeTruthy();
    // пара «база → максимум»: Ловкость 3 → 9
    expect(screen.getByText('3 → 9')).toBeTruthy();
    expect(screen.getByText('Крит. шанс')).toBeTruthy();
  });

  it('второе наведение берёт карточку из кэша — без нового запроса', async () => {
    vi.mocked(api).mockResolvedValue(DETAIL);
    render(<ItemTooltip itemId="i-1">Дуга энтропии Каланты</ItemTooltip>);
    fireEvent.mouseEnter(screen.getByText('Дуга энтропии Каланты'));
    await waitFor(() => expect(screen.getByRole('tooltip')).toBeTruthy(), { timeout: 1500 });
    cleanup();

    render(<ItemTooltip itemId="i-1">Дуга энтропии Каланты</ItemTooltip>);
    fireEvent.mouseEnter(screen.getByText('Дуга энтропии Каланты'));
    await waitFor(() => expect(screen.getByText('Сила атаки')).toBeTruthy(), { timeout: 1500 });
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
  });

  it('у предмета без импорта показывает только справочные поля', async () => {
    vi.mocked(api).mockResolvedValue({
      ...DETAIL,
      iconPath: null,
      tier: null,
      tlStats: null,
    });
    render(<ItemTooltip itemId="i-2">Клинок рассвета</ItemTooltip>);
    fireEvent.mouseEnter(screen.getByText('Клинок рассвета'));
    const tooltip = await screen.findByRole('tooltip', {}, { timeout: 1500 });
    await waitFor(
      () => expect(tooltip.textContent?.includes('Легендарный · Оружие') ?? false).toBeTruthy(),
      { timeout: 1500 },
    );
    expect(screen.queryByText('Сила атаки')).toBeNull();
  });

  it('после ошибки повторное наведение снова загружает карточку', async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(DETAIL);
    render(<ItemTooltip itemId="i-1">Дуга энтропии Каланты</ItemTooltip>);
    const trigger = screen.getByText('Дуга энтропии Каланты');

    fireEvent.mouseEnter(trigger);
    await screen.findByText('Не удалось загрузить предмет');
    fireEvent.mouseLeave(trigger);
    fireEvent.mouseEnter(trigger);

    expect(await screen.findByText('Сила атаки')).toBeTruthy();
  });

  it('показывает характеристики после нажатия на название', async () => {
    vi.mocked(api).mockResolvedValue(DETAIL);
    render(<ItemTooltip itemId="i-1">Дуга энтропии Каланты</ItemTooltip>);

    fireEvent.click(screen.getByText('Дуга энтропии Каланты'));

    expect(await screen.findByText('Сила атаки')).toBeTruthy();
  });
});
