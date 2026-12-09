import { z } from 'zod';
import { paginationFields, type Page } from './pagination';

/**
 * Справочник предметов (docs/PLAN.md, разделы 2.4 и 6, issue #92):
 * название, редкость, слот, рекомендованная стартовая цена и мультивыбор
 * «кому нужна» (ДД / Хил / Танк / Все). Ведут Офицер/Глава/Админ
 * (право items.manage), читают все члены гильдии.
 *
 * Один предмет справочника выставляется многократно отдельными лотами
 * (LootDrop → Auction), поэтому предмет нельзя удалить, пока на него
 * ссылаются лоты, — история лотов сохраняется.
 */

/** «Кому нужна» — целевые боевые роли предмета. ALL = без классовой наценки. */
export const ITEM_TARGET_ROLES = ['ALL', 'DPS', 'HEALER', 'TANK'] as const;
export type ItemTargetRole = (typeof ITEM_TARGET_ROLES)[number];

export const ITEM_TARGET_ROLE_LABELS: Record<ItemTargetRole, string> = {
  ALL: 'Все',
  DPS: 'ДД',
  HEALER: 'Хил',
  TANK: 'Танк',
};

/**
 * Редкости предмета — подсказки для формы; в БД хранится строка.
 * Словарь владельца (issue #208): Редкий / Эпический 1 / Эпический 2 /
 * Эпический 3 / Легендарный. Оружие Архибоссов не образует отдельного
 * качества — бывает «Эпический 1» или «Эпический 2» и отмечается флагом
 * `isArchboss`.
 *
 * С импортом игрового каталога (prisma/seed-items.ts) добавились низкие
 * качества «Обычный» и «Необычный» — в аукционах гильдии они не участвуют,
 * но встречаются в справочнике после заливки.
 */
export const ITEM_RARITIES = [
  'Обычный',
  'Необычный',
  'Редкий',
  'Эпический 1',
  'Эпический 2',
  'Эпический 3',
  'Легендарный',
] as const;

export function isCatalogOnlyRarity(rarity: string | null): boolean {
  return rarity === 'Обычный' || rarity === 'Необычный';
}

/**
 * Слоты предмета — подсказки для формы; в БД хранится строка. «Плащ» и
 * «Серьги» добавлены под импорт игрового каталога (seed-items.ts); у
 * созданных вручную предметов они не встречались.
 */
export const ITEM_SLOTS = [
  'Оружие',
  'Голова',
  'Нагрудник',
  'Поножи',
  'Пояс',
  'Перчатки',
  'Сапоги',
  'Ожерелье',
  'Кольцо',
  'Браслет',
  'Плащ',
  'Серьги',
  'Прочее',
] as const;

const optionalLabel = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Не длиннее ${max} символов`)
    .nullable()
    .optional()
    .transform((value) => (value ? value : null));

/** Ввод предмета справочника (создание и редактирование). */
export const itemInputSchema = z.object({
  name: z.string().trim().min(1, 'Название обязательно').max(80, 'Название: до 80 символов'),
  rarity: optionalLabel(40),
  slot: optionalLabel(40),
  /** Совместимость с прежними клиентами. Сервер вычисляет отметку сам. */
  isArchboss: z
    .boolean()
    .optional()
    .default(false)
    .describe('Сервер рассчитывает отметку по названию, слоту и редкости.'),
  targetRoles: z
    .array(z.enum(ITEM_TARGET_ROLES))
    .min(1, 'Выберите, кому нужен предмет')
    .transform((roles) => normalizeTargetRoles(roles)),
  defaultStartPrice: z
    .number()
    .int('Цена — целое число')
    .min(0, 'Цена не ниже 0')
    .max(1_000_000, 'Цена не выше 1 000 000')
    .nullable()
    .optional()
    .transform((value) => (value === undefined ? null : value)),
});
export type ItemInput = z.infer<typeof itemInputSchema>;

const itemChangeComment = z
  .string({ error: 'Укажите причину изменения' })
  .trim()
  .min(3, 'Причина должна содержать не менее 3 символов')
  .max(500, 'Причина должна содержать не более 500 символов');

export const itemUpdateInputSchema = itemInputSchema.extend({ comment: itemChangeComment });
export const itemRemoveInputSchema = z.object({ comment: itemChangeComment });

/**
 * Нормализация мультивыбора «кому нужна»: «Все» несовместимо с конкретными
 * ролями — если выбрано «Все», остаётся только оно. Порядок фиксирован.
 */
export function normalizeTargetRoles(roles: readonly ItemTargetRole[]): ItemTargetRole[] {
  if (roles.includes('ALL')) return ['ALL'];
  return ITEM_TARGET_ROLES.filter((role) => role !== 'ALL' && roles.includes(role));
}

/** Подпись целевых ролей для списков и карточек. */
export function formatTargetRoles(roles: readonly ItemTargetRole[]): string {
  return normalizeTargetRoles(roles)
    .map((role) => ITEM_TARGET_ROLE_LABELS[role])
    .join(', ');
}

/**
 * Стартовая цена лота по предмету (план 6): рекомендованная цена из
 * справочника, если задана, иначе 0.
 */
export function itemStartPrice(item: { defaultStartPrice: number | null }): number {
  return item.defaultStartPrice ?? 0;
}

/**
 * Страница справочника (issue #389): q — часть названия без учёта регистра
 * (пустая строка — весь справочник), строки по названию, при равных
 * названиях — по id.
 */
export const itemsQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .max(80)
    .transform((value) => (value ? value : undefined))
    .optional(),
  rarity: z.enum(ITEM_RARITIES).optional(),
  slot: z.enum(ITEM_SLOTS).optional(),
  isArchboss: z.enum(['true', 'false']).optional(),
  targetRole: z.enum(ITEM_TARGET_ROLES).optional(),
  ...paginationFields(200, 50),
});
export type ItemsQuery = z.infer<typeof itemsQuerySchema>;

/** Строка выбора предмета в формах (лот, дроп, желаемый предмет, фильтр лут-лога). */
export interface ItemOption {
  id: string;
  name: string;
  rarity: string | null;
  /** Отметка «Архибосс» (issue #208): желаемое архибосс-оружие выбирается по ней. */
  isArchboss: boolean;
  /** Иконка из импорта каталога TL (public/tl-icons); null — создан вручную. */
  iconPath: string | null;
}

/**
 * Ранг редкости для сортировки по убыванию качества: индекс в словаре
 * ITEM_RARITIES (они перечислены от «Обычного» к «Легендарному»);
 * неизвестная или пустая редкость — (-1), оказывается в конце списка.
 */
export function rarityRank(rarity: string | null): number {
  if (!rarity) return -1;
  const index = (ITEM_RARITIES as readonly string[]).indexOf(rarity);
  return index;
}

/**
 * Сортировка предметов по убыванию редкости, внутри группы — по названию.
 * Для пикеров аукциона (решение владельца от 2026-12-06): высокое качество
 * сверху. Неизвестные редкости — в конец, по алфавиту.
 */
export function sortItemsByRarityDesc<T extends { rarity: string | null; name: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const diff = rarityRank(b.rarity) - rarityRank(a.rarity);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name, 'ru');
  });
}

/** Строка справочника в API и UI. */
export interface ItemRow {
  id: string;
  name: string;
  rarity: string | null;
  slot: string | null;
  /** Отметка «Архибосс» (issue #208): желаемое архибосс-оружие выбирается по ней. */
  isArchboss: boolean;
  targetRoles: ItemTargetRole[];
  /** Рекомендованная стартовая цена; null — не задана (лот стартует с 0). */
  defaultStartPrice: number | null;
  /** Сколько раз предмет выставлялся лотами; занятый предмет не удаляется. */
  lotsCount: number;
  /** Иконка из импорта каталога TL (public/tl-icons); null — создан вручную. */
  iconPath: string | null;
  /** Тир из импорта (T1/T2/T3); null — создан вручную. */
  tier: string | null;
}

/** Страница справочника с общим числом предметов под поиск. */
export type ItemPage = Page<ItemRow>;

/* ------------------------------------------------------------------ */
/* Импорт игрового каталога TL (prisma/seed-items.ts): характеристики  */
/* предмета для тултипа. Источник — выгрузка tl-build.ru (дата-майн    */
/* клиента игры). Вручную не заполняется.                              */
/* ------------------------------------------------------------------ */

/**
 * Ключ стата выгрузки → подпись в тултипе терминами игры (как в клиенте
 * TL и на tl-build.ru — источник выгрузки; issue #429). Ключи канонические
 * — строчными и через подчёркивание; регистр и CamelCase («Int»,
 * «AllCriticalAttack» у бонусов сетов T1–T2) сводит `tlStatKey`.
 */
export const TL_STAT_LABELS: Record<string, string> = {
  // Базовые характеристики оружия, брони и щита.
  attack_power_main_hand: 'Макс. урон',
  bonus_attack_power_main_hand: 'Базовый урон',
  attack_power_off_hand: 'Сила атаки (парное оружие)',
  bonus_attack_power_off_hand: 'Урон парного оружия',
  attack_range_main_hand: 'Радиус атаки',
  attack_speed_main_hand: 'Скорость атаки',
  off_hand_attack_chance: 'Шанс атаки парным оружием',
  melee_armor: 'Защита (ближний бой)',
  range_armor: 'Защита (дальний бой)',
  magic_armor: 'Защита (магия)',
  damage_reduction: 'Снижение урона',
  front_damage_reduction: 'Снижение урона (лобовая атака)',
  side_damage_reduction: 'Снижение урона (атака с фланга)',
  damage_reduction_penetration: 'Дополнит. урон',
  shield_block_chance: 'Блокирование щитом',
  shield_block_efficiency: 'Прочность щита',
  shield_modifier: 'Эффективность создаваемых щитов',
  shield_taken_modifier: 'Эффективность получаемых щитов',
  // Атрибуты и ресурсы (extraStats выгрузки).
  str: 'Сила',
  dex: 'Ловкость',
  int: 'Мудрость',
  per: 'Восприятие',
  con: 'Стойкость',
  hp_max: 'Макс. здоровье',
  hp_regen: 'Восстановление здоровья',
  stamina_regen: 'Восстановление выносливости',
  cost_max: 'Макс. мана',
  cost_regen: 'Восстановление маны',
  cost_consumption_modifier: 'Эффективность расхода маны',
  // Меткость, шанс крит. удара и мощной атаки; уклонение и устойчивость к ним.
  all_accuracy: 'Меткость',
  melee_accuracy: 'Меткость (ближний бой)',
  range_accuracy: 'Меткость (дальний бой)',
  magic_accuracy: 'Меткость (магия)',
  all_evasion: 'Уклонение',
  melee_evasion: 'Уклонение (ближний бой)',
  range_evasion: 'Уклонение (дальний бой)',
  magic_evasion: 'Уклонение (магия)',
  all_critical_attack: 'Шанс крит. удара',
  magic_critical_attack: 'Шанс крит. удара (магия)',
  all_critical_defense: 'Устойчивость',
  melee_critical_defense: 'Устойчивость (ближний бой)',
  range_critical_defense: 'Устойчивость (дальний бой)',
  magic_critical_defense: 'Устойчивость (магия)',
  all_double_attack: 'Шанс мощн. атаки',
  melee_double_attack: 'Шанс мощн. атаки (ближний бой)',
  range_double_attack: 'Шанс мощн. атаки (дальний бой)',
  magic_double_attack: 'Шанс мощн. атаки (магия)',
  all_double_defense: 'Устойчивость к мощн. атакам',
  melee_double_defense: 'Устойчивость к мощн. атакам (ближний бой)',
  // Позиция относительно цели: лобовая атака и атака с фланга.
  front_all_critical_defense: 'Устойчивость (лобовая атака)',
  front_critical_defense: 'Устойчивость (лобовая атака)',
  front_all_double_defense: 'Устойчивость к мощн. лобовым атакам',
  front_double_defense: 'Устойчивость к мощн. лобовым атакам',
  front_all_evasion: 'Уклонение (лобовая атака)',
  front_evasion: 'Уклонение (лобовая атака)',
  side_all_critical_defense: 'Устойчивость (атака с фланга)',
  side_critical_defense: 'Устойчивость (атака с фланга)',
  side_all_double_defense: 'Устойчивость к мощн. атакам с фланга',
  side_double_defense: 'Устойчивость к мощн. атакам с фланга',
  side_all_evasion: 'Уклонение (атака с фланга)',
  side_evasion: 'Уклонение (атака с фланга)',
  // Действуют только против игроков.
  pvp_all_critical_defense: '[PvP] Устойчивость',
  pvp_all_double_attack: '[PvP] Шанс мощн. атаки',
  pvp_all_double_defense: '[PvP] Устойчивость к мощн. атакам',
  pvp_magic_double_attack: '[PvP] Шанс мощн. атаки (магия)',
  pvp_melee_double_attack: '[PvP] Шанс мощн. атаки (ближний бой)',
  pvp_range_accuracy: '[PvP] Меткость (дальний бой)',
  pvp_range_critical_attack: '[PvP] Шанс крит. удара (дальний бой)',
  // Урон и эффекты умений.
  critical_damage_dealt_modifier: 'Крит. урон',
  critical_damage_taken_modifier: 'Сопротивление крит. урону',
  double_damage_dealt_modifier: 'Урон мощной атаки',
  double_damage_taken_modifier: 'Сопротивление урону мощной атаки',
  skill_cooldown_modifier: 'Скорость восстановления умений',
  attack_speed_modifier: 'Скорость атаки',
  move_speed_modifier: 'Скорость передвижения',
  attack_range_modifier: 'Радиус атаки',
  skill_power_amplification: 'Повышение урона умений',
  skill_power_resistance: 'Сопротивление умениям',
  buff_given_duration_modifier: 'Длит. положит. эффектов',
  debuff_taken_duration_modifier: 'Длит. негатив. эффектов',
  heal_modifier: 'Эффективность исцеления',
  continuous_heal_modifier: 'Эффективность периодического исцеления',
  all_species_damage_amplification: 'Повышение урона по монстрам',
  bonus_creation_attack_power: 'Дополнит. урон (механизмы)',
  bonus_undead_attack_power: 'Дополнит. урон (нежить)',
  bonus_animal_attack_power: 'Дополнит. урон (звери)',
  bonus_grankus_attack_power: 'Дополнит. урон (гуманоиды)',
  // Контроль и импульс: шанс наложить состояние и сопротивление ему.
  weaken_accuracy: 'Ослабление',
  stun_accuracy: 'Оглушение',
  bind_accuracy: 'Оковы',
  sleep_accuracy: 'Сон',
  blind_accuracy: 'Страх',
  silence_accuracy: 'Немота',
  petrification_accuracy: 'Паралич',
  weaken_tolerance: 'Сопротивление ослаблению',
  stun_tolerance: 'Сопротивление оглушению',
  bind_tolerance: 'Сопротивление оковам',
  sleep_tolerance: 'Сопротивление сну',
  silence_tolerance: 'Сопротивление немоте',
  petrification_tolerance: 'Сопротивление параличу',
  collide_amplification: 'Импульс',
  collide_resistance: 'Сопротивление импульсу',
};

/**
 * Ключ стата выгрузки в каноническом виде — строчными через подчёркивание:
 * «Int» → int, «AllCriticalAttack» → all_critical_attack, «HpMax» → hp_max.
 */
export function tlStatKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

/** Подпись стата терминами игры; незнакомому ключу — человекочитаемый вид. */
export function tlStatLabel(key: string): string {
  return TL_STAT_LABELS[tlStatKey(key)] ?? formatTraitKey(key);
}

/** Бонус по стату: тип — ключ из TL_STAT_LABELS, значение — величина. */
const tlStatBonusSchema = z.object({
  type: z.string(),
  value: z.number(),
});

/** Пассивка сет-бонуса: имя и описание из игры. */
const tlSetPassiveSchema = z.object({
  name: z.string(),
  description: z.string(),
});

/** Специальный перк уникального предмета. */
const tlSpecialPerkSchema = z.object({
  name: z.string(),
  /** Путь к иконке перка (public/tl-icons); может отсутствовать. */
  iconPath: z.string().nullable().default(null),
  description: z.string(),
});

/**
 * Характеристики предмета из импорта (Item.tlStats): базовые статы,
 * дополнительные свойства (атрибуты, меткость, крит…), спец.перк, сет.
 * Строки тултипа собирают `tlStatLines` и `tlSetBonusLines`.
 */
export const tlItemStatsSchema = z.object({
  requiredLevel: z.number().int().nullable().default(null),
  baseStats: z.record(z.string(), z.number()).default({}),
  /** Те же статы на максимальной заточке предмета. */
  baseStatsMax: z.record(z.string(), z.number()).default({}),
  extraStats: z.record(z.string(), z.number()).default({}),
  extraStatsMax: z.record(z.string(), z.number()).default({}),
  /** Максимальный уровень заточки (T3 — 12); null — неизвестен. */
  enchantMaxLevel: z.number().int().nullable().default(null),
  specialPerk: tlSpecialPerkSchema.nullable().default(null),
  setName: z.string().nullable().default(null),
  setBonuses: z
    .array(
      z.object({
        /** Со скольких кусков сета даётся бонус. */
        pieces: z.number().int(),
        stats: z.array(tlStatBonusSchema).default([]),
        passives: z.array(tlSetPassiveSchema).default([]),
      }),
    )
    .default([]),
});
export type TlItemStats = z.infer<typeof tlItemStatsSchema>;

/* ------------------------------------------------------------------ */
/* Игровые единицы: выгрузка хранит значения в разном масштабе, и без  */
/* перевода тултип показывает «Крит. шанс 2 500» вместо «250» (#429).  */
/* ------------------------------------------------------------------ */

interface TlStatFormat {
  /** Во сколько раз значение выгрузки больше игрового. */
  mul: number;
  suffix: string;
  /** Дописывать «+» перед положительным значением — как в игре: «+8%». */
  sign: boolean;
}

/** Шансы в сотых долях процента: 2400 → «24%». */
const TL_STAT_PERCENT = new Set([
  'off_hand_attack_chance',
  'shield_block_chance',
  'shield_block_efficiency',
]);
/** Модификаторы, у которых игра показывает знак. */
const TL_STAT_SIGNED_MODIFIER = new Set([
  'attack_speed_modifier',
  'move_speed_modifier',
  'buff_given_duration_modifier',
  'cost_consumption_modifier',
  'debuff_taken_duration_modifier',
  'heal_modifier',
  'skill_cooldown_modifier',
]);
/** Восстановление ресурсов в тысячных долях: 37 500 → «37,5». */
const TL_STAT_REGEN = /^(cost|hp|stamina)_regen$/;
/** Рейтинги в десять раз больше игрового значения: 440 → «44». */
const TL_STAT_RATING =
  /(^|_)(accuracy|critical_attack|critical_defense|double_attack|double_defense|evasion)$/;
const TL_STAT_RATING_POWER = new Set([
  'skill_power_amplification',
  'skill_power_resistance',
  'all_species_damage_amplification',
]);
/** Шанс наложить состояние и сопротивление ему — в сорок раз: 2480 → «62». */
const TL_STAT_CONTROL =
  /^(bind|blind|collide|petrification|silence|sleep|stun|weaken)_(accuracy|tolerance|amplification|resistance)$/;

/** Правило показа значений стата; ключ — в любом регистре выгрузки. */
export function tlStatFormat(key: string): TlStatFormat {
  const stat = tlStatKey(key);
  if (stat === 'attack_speed_main_hand') return { mul: 0.001, suffix: ' с', sign: false };
  if (stat === 'attack_range_main_hand') return { mul: 0.01, suffix: ' м', sign: false };
  if (stat.endsWith('_modifier')) {
    return { mul: 0.01, suffix: '%', sign: TL_STAT_SIGNED_MODIFIER.has(stat) };
  }
  if (TL_STAT_PERCENT.has(stat)) return { mul: 0.01, suffix: '%', sign: false };
  if (TL_STAT_REGEN.test(stat)) return { mul: 0.001, suffix: '', sign: false };
  if (TL_STAT_CONTROL.test(stat)) return { mul: 0.025, suffix: '', sign: false };
  if (TL_STAT_RATING.test(stat) || TL_STAT_RATING_POWER.has(stat)) {
    return { mul: 0.1, suffix: '', sign: false };
  }
  return { mul: 1, suffix: '', sign: false };
}

/** Значение стата в игровых единицах: 37 500 → «37,5», 2400 → «24%», 605 → «0,605 с», 500 → «0,5 с». */
export function formatTlStatValue(key: string, value: number): string {
  const { mul, suffix, sign } = tlStatFormat(key);
  const scaled = Math.round(value * mul * 1000) / 1000;
  const number = scaled.toLocaleString('ru-RU', { maximumFractionDigits: 3 });
  return `${sign && scaled > 0 ? '+' : ''}${number}${suffix}`;
}

/** Текст описания из выгрузки: абзацы сохраняются, пробелы по краям строки убираются. */
export function tlDescriptionText(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

/** Строка характеристики в тултипе: значение без заточки и на максимальной. */
export interface TlStatLine {
  /** Канонический ключ стата; у урона оружия — attack_power_main_hand / attack_power_off_hand. */
  key: string;
  label: string;
  /** Значение без заточки в игровых единицах. */
  value: string;
  /** Значение на максимальной заточке; null — не меняется. */
  max: string | null;
}

type TlStatValues = Record<string, number>;

/** Урон оружия, как в игре: минимум — на 1 выше базового урона, максимум — базовый плюс максимальный. */
function weaponDamage(attackPower: number, bonusAttackPower: number): string {
  const min = (bonusAttackPower + 1).toLocaleString('ru-RU');
  const max = (attackPower + bonusAttackPower).toLocaleString('ru-RU');
  return `${min}–${max}`;
}

/**
 * Характеристики предмета одним списком, как в игре (#429): урон оружия —
 * диапазоном, статы с одним ключом из базовых и дополнительных складываются
 * («Снижение урона» 31 и 18 → 49). Порядок — выгрузки: базовые, затем
 * дополнительные.
 */
export function tlStatLines(stats: TlItemStats): TlStatLine[] {
  // Ключи выгрузки → канонические: «Int» и «int» — один стат.
  const canon = (values: TlStatValues | undefined): TlStatValues => {
    const result: TlStatValues = {};
    for (const [key, value] of Object.entries(values ?? {})) {
      const stat = tlStatKey(key);
      result[stat] = (result[stat] ?? 0) + value;
    }
    return result;
  };
  const base = canon(stats.baseStats);
  const extra = canon(stats.extraStats);
  const baseMax = canon(stats.baseStatsMax);
  const extraMax = canon(stats.extraStatsMax);
  const at = (values: TlStatValues, key: string): number => values[key] ?? 0;
  const keys: string[] = [];
  for (const key of [...Object.keys(base), ...Object.keys(extra)]) {
    if (!keys.includes(key)) keys.push(key);
  }

  const lines: TlStatLine[] = [];
  for (const key of keys) {
    const bonusKey = `bonus_${key}`;
    const damageKey = key === 'attack_power_main_hand' || key === 'attack_power_off_hand';
    if (damageKey && at(base, bonusKey) > 0) {
      const range = (scaled: TlStatValues) =>
        weaponDamage(at(scaled, key) || at(base, key), at(scaled, bonusKey) || at(base, bonusKey));
      const value = range(base);
      const max = range(baseMax);
      lines.push({
        key,
        label: key === 'attack_power_main_hand' ? 'Урон' : 'Урон парного оружия',
        value,
        max: max === value ? null : max,
      });
      continue;
    }
    // Базовый урон показан внутри диапазона урона.
    if (
      (key === 'bonus_attack_power_main_hand' || key === 'bonus_attack_power_off_hand') &&
      at(base, key.replace('bonus_', '')) > 0
    ) {
      continue;
    }
    const value = at(base, key) + at(extra, key);
    const max = (at(baseMax, key) || at(base, key)) + (at(extraMax, key) || at(extra, key));
    lines.push({
      key,
      label: tlStatLabel(key),
      value: formatTlStatValue(key, value),
      max: max === value ? null : formatTlStatValue(key, max),
    });
  }
  return lines;
}

/** Бонус комплекта за 2/3/4 предмета: статы в игровых единицах и пассивки. */
export interface TlSetBonusLines {
  pieces: number;
  stats: TlStatLine[];
  passives: { name: string; description: string }[];
}

/** Бонус сета для тултипа: ключи статистики приходят и в CamelCase («HpMax»). */
export function tlSetBonusLines(bonus: TlItemStats['setBonuses'][number]): TlSetBonusLines {
  return {
    pieces: bonus.pieces,
    stats: bonus.stats.map((stat) => ({
      key: tlStatKey(stat.type),
      label: tlStatLabel(stat.type),
      value: formatTlStatValue(stat.type, stat.value),
      max: null,
    })),
    passives: bonus.passives.map((passive) => ({
      name: passive.name.trim(),
      description: tlDescriptionText(passive.description),
    })),
  };
}

/**
 * Человекочитаемый ключ трейта из выгрузки: «kAllCriticalAttack» →
 * «All Critical Attack». Словарь переводов трейтов в проекте не ведётся —
 * в тултипе показываем как есть.
 */
export function formatTraitKey(key: string): string {
  return key.replace(/^k/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** Полная карточка предмета для тултипа (GET /items/:id). */
export interface ItemDetail extends ItemRow {
  /** Характеристики из импорта; null — у созданных вручную предметов. */
  tlStats: TlItemStats | null;
}
