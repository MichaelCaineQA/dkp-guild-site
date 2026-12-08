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

/** «Лучезарный жезл Камнелома» — данные выгрузки. */
const WAND = {
  ...DETAIL,
  id: 'i-wand',
  name: 'Лучезарный жезл Камнелома',
  isArchboss: false,
  tier: 'T3',
  tlStats: {
    requiredLevel: 1,
    baseStats: {
      attack_power_main_hand: 63,
      bonus_attack_power_main_hand: 74,
      attack_speed_main_hand: 500,
      attack_range_main_hand: 1400,
    },
    baseStatsMax: {
      attack_power_main_hand: 85,
      bonus_attack_power_main_hand: 100,
      attack_speed_main_hand: 500,
      attack_range_main_hand: 1400,
    },
    extraStats: { str: 6, Int: 2, skill_cooldown_modifier: 200, cost_max: 75 },
    extraStatsMax: { str: 12, Int: 8, skill_cooldown_modifier: 800, cost_max: 975 },
    enchantMaxLevel: 12,
    specialPerk: {
      name: 'Звёздная стена Камнелома',
      iconPath: null,
      description: 'Использование умения «Быстрое исцеление»…\r\nВремя восстановления 30 сек.',
    },
    setName: null,
    setBonuses: [],
  },
};

/** «Панцирные сапоги Ордена крови» — сет «Традиции Ордена крови». */
const BOOTS = {
  ...DETAIL,
  id: 'i-boots',
  name: 'Панцирные сапоги Ордена крови',
  isArchboss: false,
  slot: 'Сапоги',
  tier: 'T3',
  rarity: 'Эпический 3',
  tlStats: {
    requiredLevel: 1,
    baseStats: { melee_armor: 270, range_armor: 270, damage_reduction: 31 },
    baseStatsMax: { melee_armor: 390, range_armor: 390, damage_reduction: 31 },
    extraStats: { str: 3, dex: 2, hp_max: 375, damage_reduction: 18, move_speed_modifier: 330 },
    extraStatsMax: { str: 6, dex: 5, hp_max: 825, damage_reduction: 18, move_speed_modifier: 720 },
    enchantMaxLevel: 12,
    specialPerk: null,
    setName: 'Традиции Ордена крови',
    setBonuses: [
      {
        pieces: 2,
        stats: [{ type: 'all_critical_attack', value: 2500 }],
        passives: [
          { name: 'Рыцарь Ордена крови', description: 'Шанс критического удара +250 ед.' },
        ],
      },
      {
        pieces: 4,
        stats: [{ type: 'critical_damage_dealt_modifier', value: 1500 }],
        passives: [
          {
            name: 'Рыцарь Ордена крови',
            description:
              'Критический урон +15%\nНанесение критического удара на 3 сек. повышает критический урон на 1,5% (суммируется до 10 раз).',
          },
        ],
      },
    ],
  },
};

/** Строка «подпись значение» тултипа по подписи. */
const rowText = (label: string) => screen.getByText(label).parentElement?.textContent ?? '';

async function openTooltip(name: string) {
  render(<ItemTooltip itemId="i-1">{name}</ItemTooltip>);
  fireEvent.mouseEnter(screen.getByText(name));
  return screen.findByRole('tooltip', {}, { timeout: 1500 });
}

describe('ItemTooltip: тултип предмета при наведении', () => {
  beforeEach(() => {
    vi.mocked(api).mockReset();
    clearItemTooltipCache();
  });

  afterEach(() => cleanup());

  it('по наведению грузит карточку и показывает статы и перк', async () => {
    vi.mocked(api).mockResolvedValue(DETAIL);
    const tooltip = await openTooltip('Дуга энтропии Каланты');
    expect(await screen.findByText('Макс. урон', {}, { timeout: 1500 })).toBeTruthy();

    expect(vi.mocked(api)).toHaveBeenCalledWith('/items/i-1');
    expect(tooltip.textContent).toContain('Легендарный · T1 · Оружие · Архибосс');
    expect(screen.getByText('Зов энтропии')).toBeTruthy();
    // подписи — терминами игры; игровая единица: 1600 → «16 м»
    expect(screen.getByText('Радиус атаки')).toBeTruthy();
    expect(screen.getByText('16 м')).toBeTruthy();
    // один список характеристик, на максимальной заточке значения выше
    expect(screen.getByText(/Характеристики \(без заточки \u2192 \+12\)/)).toBeTruthy();
    expect(screen.queryByText(/Свойства/)).toBeNull();
    expect(rowText('Ловкость')).toBe('Ловкость3 → 9');
    expect(rowText('Макс. урон')).toBe('Макс. урон61 → 85');
    // рейтинг в тултипе был «Крит. шанс 200», в игре — 20
    expect(rowText('Шанс крит. удара')).toBe('Шанс крит. удара20');
    expect(screen.queryByText('Крит. шанс')).toBeNull();
  });

  it('оружие: урон диапазоном и одна строка на стат', async () => {
    vi.mocked(api).mockResolvedValue(WAND);
    await openTooltip('Лучезарный жезл Камнелома');
    await screen.findByText('Урон', {}, { timeout: 1500 });

    // 63 + 74 → 75–137, на +12: 85 + 100 → 101–185; базовый урон не идёт отдельной строкой
    expect(rowText('Урон')).toBe('Урон75–137 → 101–185');
    expect(screen.queryByText('Базовый урон')).toBeNull();
    expect(screen.queryByText('Макс. урон')).toBeNull();
    expect(rowText('Скорость атаки')).toBe('Скорость атаки0,5 с');
    expect(rowText('Радиус атаки')).toBe('Радиус атаки14 м');
    // «Int» выгрузки — это Мудрость; у модификаторов — знак, как в игре
    expect(rowText('Мудрость')).toBe('Мудрость2 → 8');
    expect(rowText('Скорость восстановления умений')).toBe(
      'Скорость восстановления умений+2% → +8%',
    );
    expect(rowText('Макс. мана')).toBe('Макс. мана75 → 975');
    // абзацы описания перка сохраняются
    const perk = screen.getByText(/Использование умения «Быстрое исцеление»/);
    expect(perk.textContent).toContain('\nВремя восстановления 30 сек.');
    expect(perk.className).toContain('whitespace-pre-line');
  });

  it('сет: бонусы в игровых единицах, пассивка — именем с точкой и с абзацами', async () => {
    vi.mocked(api).mockResolvedValue(BOOTS);
    const tooltip = await openTooltip('Панцирные сапоги Ордена крови');
    await screen.findByText('Сет: Традиции Ордена крови', {}, { timeout: 1500 });

    // было «Крит. шанс +2 500» и «Крит. урон +1 500»
    expect(screen.getByText('2 шт.:')).toBeTruthy();
    expect(rowText('Шанс крит. удара')).toBe('Шанс крит. удара250');
    expect(screen.getByText('4 шт.:')).toBeTruthy();
    expect(rowText('Крит. урон')).toBe('Крит. урон15%');
    expect(tooltip.textContent).not.toContain('500');

    const passives = screen.getAllByText('Рыцарь Ордена крови.');
    expect(passives).toHaveLength(2);
    for (const passive of passives) expect(passive.className).toContain('text-accent');
    const fourPiece = passives[1].parentElement;
    expect(fourPiece?.textContent).toBe(
      'Рыцарь Ордена крови. Критический урон +15%\nНанесение критического удара на 3 сек. повышает критический урон на 1,5% (суммируется до 10 раз).',
    );
    expect(fourPiece?.className).toContain('whitespace-pre-line');
    expect(screen.queryByText('Рыцарь Ордена крови:')).toBeNull();
  });

  it('один стат из базовых и дополнительных складывается в одну строку', async () => {
    vi.mocked(api).mockResolvedValue(BOOTS);
    await openTooltip('Панцирные сапоги Ордена крови');
    await screen.findByText('Снижение урона', {}, { timeout: 1500 });

    // 31 + 18 → 49, а не две строки «31» и «18»
    expect(screen.getAllByText('Снижение урона')).toHaveLength(1);
    expect(rowText('Снижение урона')).toBe('Снижение урона49');
    expect(rowText('Скорость передвижения')).toBe('Скорость передвижения+3,3% → +7,2%');
  });

  it('второе наведение берёт карточку из кэша — без нового запроса', async () => {
    vi.mocked(api).mockResolvedValue(DETAIL);
    render(<ItemTooltip itemId="i-1">Дуга энтропии Каланты</ItemTooltip>);
    fireEvent.mouseEnter(screen.getByText('Дуга энтропии Каланты'));
    await waitFor(() => expect(screen.getByRole('tooltip')).toBeTruthy(), { timeout: 1500 });
    cleanup();

    render(<ItemTooltip itemId="i-1">Дуга энтропии Каланты</ItemTooltip>);
    fireEvent.mouseEnter(screen.getByText('Дуга энтропии Каланты'));
    await waitFor(() => expect(screen.getByText('Макс. урон')).toBeTruthy(), { timeout: 1500 });
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
  });

  it('у предмета без импорта показывает только справочные поля', async () => {
    vi.mocked(api).mockResolvedValue({
      ...DETAIL,
      iconPath: null,
      tier: null,
      tlStats: null,
    });
    const tooltip = await openTooltip('Дуга энтропии Каланты');
    await waitFor(
      () => expect(tooltip.textContent?.includes('Легендарный · Оружие') ?? false).toBeTruthy(),
      { timeout: 1500 },
    );
    expect(screen.queryByText('Макс. урон')).toBeNull();
    expect(screen.queryByText(/Характеристики/)).toBeNull();
  });

  it('после ошибки повторное наведение снова загружает карточку', async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(DETAIL);
    render(<ItemTooltip itemId="i-1">Дуга энтропии Каланты</ItemTooltip>);
    const trigger = screen.getByText('Дуга энтропии Каланты');

    fireEvent.mouseEnter(trigger);
    await screen.findByText('Не удалось загрузить предмет');
    fireEvent.mouseLeave(trigger);
    fireEvent.mouseEnter(trigger);

    expect(await screen.findByText('Макс. урон')).toBeTruthy();
  });

  it('показывает характеристики после нажатия на название', async () => {
    vi.mocked(api).mockResolvedValue(DETAIL);
    render(<ItemTooltip itemId="i-1">Дуга энтропии Каланты</ItemTooltip>);

    fireEvent.click(screen.getByText('Дуга энтропии Каланты'));

    expect(await screen.findByText('Макс. урон')).toBeTruthy();
  });
});
