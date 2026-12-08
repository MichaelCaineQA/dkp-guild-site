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
  /** Отметка «Архибосс» (issue #208): оружие Архибоссов, отдельного качества нет. */
  isArchboss: z.boolean().optional().default(false),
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

/** Ключи базовых характеристик предмета из выгрузки → подписи в тултипе. */
export const TL_STAT_LABELS: Record<string, string> = {
  attack_power_main_hand: 'Сила атаки',
  bonus_attack_power_main_hand: 'Бонусная сила атаки',
  attack_range_main_hand: 'Радиус атаки',
  attack_speed_main_hand: 'Скорость атаки',
  attack_power_off_hand: 'Сила атаки (вторая рука)',
  bonus_attack_power_off_hand: 'Бонусная сила атаки (вторая рука)',
  off_hand_attack_chance: 'Шанс атаки второй рукой',
  melee_armor: 'Защита в ближнем бою',
  range_armor: 'Защита в дальнем бою',
  magic_armor: 'Магическая защита',
  damage_reduction: 'Снижение урона',
  shield_block_chance: 'Шанс блока щитом',
  shield_block_efficiency: 'Эффективность блока',
  // Дополнительные свойства (extraStats импорта): атрибуты и боевые статы.
  str: 'Сила',
  dex: 'Ловкость',
  int: 'Мудрость',
  Int: 'Мудрость',
  per: 'Восприятие',
  con: 'Выносливость',
  hp_max: 'Макс. здоровье',
  hp_regen: 'Регенерация здоровья',
  stamina_regen: 'Регенерация выносливости',
  cost_max: 'Макс. ресурс',
  cost_regen: 'Регенерация ресурса',
  cost_consumption_modifier: 'Расход ресурса',
  all_accuracy: 'Меткость',
  melee_accuracy: 'Меткость в ближнем бою',
  range_accuracy: 'Меткость в дальнем бою',
  magic_accuracy: 'Магическая меткость',
  all_evasion: 'Уклонение',
  melee_evasion: 'Уклонение в ближнем бою',
  range_evasion: 'Уклонение в дальнем бою',
  magic_evasion: 'Магическое уклонение',
  front_evasion: 'Уклонение спереди',
  side_evasion: 'Уклонение сбоку',
  all_critical_attack: 'Крит. шанс',
  magic_critical_attack: 'Магический крит. шанс',
  all_critical_defense: 'Крит. защита',
  melee_critical_defense: 'Крит. защита в ближнем бою',
  range_critical_defense: 'Крит. защита в дальнем бою',
  magic_critical_defense: 'Магическая крит. защита',
  front_critical_defense: 'Крит. защита спереди',
  side_critical_defense: 'Крит. защита сбоку',
  critical_damage_dealt_modifier: 'Крит. урон',
  critical_damage_taken_modifier: 'Получаемый крит. урон',
  all_double_attack: 'Шанс двойной атаки',
  melee_double_attack: 'Двойная атака в ближнем бою',
  range_double_attack: 'Двойная атака в дальнем бою',
  magic_double_attack: 'Магическая двойная атака',
  all_double_defense: 'Защита от двойной атаки',
  melee_double_defense: 'Защита от двойной атаки в ближнем бою',
  front_double_defense: 'Защита от двойной атаки спереди',
  side_double_defense: 'Защита от двойной атаки сбоку',
  front_all_double_defense: 'Защита от двойной атаки спереди',
  side_all_double_defense: 'Защита от двойной атаки сбоку',
  front_all_critical_defense: 'Крит. защита спереди',
  side_all_critical_defense: 'Крит. защита сбоку',
  front_all_evasion: 'Уклонение спереди',
  side_all_evasion: 'Уклонение сбоку',
  double_damage_dealt_modifier: 'Урон двойной атаки',
  double_damage_taken_modifier: 'Получаемый урон от двойной атаки',
  damage_reduction_penetration: 'Игнорирование снижения урона',
  front_damage_reduction: 'Снижение урона спереди',
  side_damage_reduction: 'Снижение урона сбоку',
  skill_cooldown_modifier: 'Откат умений',
  attack_speed_modifier: 'Скорость атаки',
  move_speed_modifier: 'Скорость передвижения',
  attack_range_modifier: 'Дальность атаки (бонус)',
  shield_modifier: 'Бонус блока щитом',
  skill_power_amplification: 'Усиление умений',
  skill_power_resistance: 'Сопротивление умениям',
  buff_given_duration_modifier: 'Длительность баффов',
  debuff_taken_duration_modifier: 'Длительность дебаффов',
  heal_modifier: 'Исцеление',
  continuous_heal_modifier: 'Постоянное восстановление HP',
  collide_amplification: 'Урон от столкновения',
  collide_resistance: 'Сопротивление столкновению',
  all_species_damage_amplification: 'Урон по всем видам',
  bonus_creation_attack_power: 'Урон по созданиям',
  bonus_undead_attack_power: 'Урон по нежити',
  bonus_animal_attack_power: 'Урон по зверям',
  bonus_grankus_attack_power: 'Урон по Гранкусу',
  weaken_accuracy: 'Шанс ослабления',
  stun_accuracy: 'Шанс оглушения',
  bind_accuracy: 'Шанс обездвиживания',
  sleep_accuracy: 'Шанс усыпления',
  blind_accuracy: 'Шанс ослепления',
  silence_accuracy: 'Шанс безмолвия',
  petrification_accuracy: 'Шанс окаменения',
  weaken_tolerance: 'Сопротивление ослаблению',
  stun_tolerance: 'Сопротивление оглушению',
  bind_tolerance: 'Сопротивление обездвиживанию',
  sleep_tolerance: 'Сопротивление усыплению',
  silence_tolerance: 'Сопротивление безмолвию',
  petrification_tolerance: 'Сопротивление окаменению',
  pvp_melee_double_attack: 'PvP: двойная атака в ближнем бою',
  pvp_range_critical_attack: 'PvP: дальний крит. шанс',
  pvp_range_accuracy: 'PvP: меткость в дальнем бою',
  pvp_magic_double_attack: 'PvP: магическая двойная атака',
  pvp_all_critical_defense: 'PvP: крит. защита',
  pvp_all_double_attack: 'PvP: шанс двойной атаки',
  pvp_all_double_defense: 'PvP: защита от двойной атаки',
};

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
 * Порядок статов в тултипе — по TL_STAT_LABELS.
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

/**
 * Значение стата с игровыми единицами (как в клиенте TL): радиус атаки —
 * в метрах (350 → «3,5 м»), скорость атаки — в секундах на удар
 * (743 → «0,743 с»), бонус дальности — в метрах, остальное — как есть.
 */
export function formatTlStatValue(key: string, value: number): string {
  if (key === 'attack_range_main_hand' || key === 'attack_range_modifier') {
    return `${(value / 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} м`;
  }
  if (key === 'attack_speed_main_hand') {
    return `${(value / 1000).toLocaleString('ru-RU', { minimumFractionDigits: 3 })} с`;
  }
  // Модификаторы в выгрузке — в тысячных долях: 200 → «2%», 1500 → «15%».
  if (key.endsWith('_modifier')) {
    return `${(value / 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`;
  }
  return value.toLocaleString('ru-RU');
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
