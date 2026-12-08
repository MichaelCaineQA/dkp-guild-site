import { tlItemStatsSchema, type TlItemStats } from './items';

/**
 * Импорт игрового каталога Throne and Liberty (docs/PLAN.md 2.4, решение
 * владельца от 2026-12-06): справочник наполняется выгрузкой дата-майна
 * клиента игры (tl-build.ru, prisma/data/tl-items.json, заливает
 * apps/api/prisma/seed-items.ts). Здесь — чистая логика маппинга выгрузки
 * на словари справочника; хранение и БД — в сиде.
 */

/** Строка выгрузки tl-items.json (см. scripts/build_tl_items_data.py). */
export interface TlSeedItem {
  /** id предмета в выгрузке (для происхождения, в БД не пишется). */
  gameId: string;
  name: string;
  rarity: string | null;
  slot: string | null;
  tier: string | null;
  iconPath: string | null;
  isArchboss: boolean;
  requiredLevel: number | null;
  baseStats: Record<string, number>;
  /** Базовые статы на максимальной заточке (база + enchantScaling[max]). */
  baseStatsMax: Record<string, number>;
  /** Дополнительные свойства: атрибуты (сила/ловкость/…), меткость, крит и т.д. */
  extraStats: Record<string, number>;
  /** Свойства на максимальной заточке. */
  extraStatsMax: Record<string, number>;
  /** Максимальный уровень заточки предмета (T3 — 12). */
  enchantMaxLevel: number | null;
  traits: string[];
  specialPerk: { name: string; iconPath: string | null; description: string } | null;
  setName: string | null;
  setBonuses: {
    pieces: number;
    stats: { type: string; value: number }[];
    passives: { name: string; description: string }[];
  }[];
}

/** Маппинг грейдов выгрузки на словарь редкостей справочника (issue #208). */
export const TL_GRADE_TO_RARITY: Record<string, string> = {
  Common: 'Обычный',
  Uncommon: 'Необычный',
  Rare: 'Редкий',
  // У «Редкого» уровней качества в словаре нет — редкие Rare2 сводим к «Редкий».
  Rare2: 'Редкий',
  Epic: 'Эпический 1',
  Epic2: 'Эпический 2',
  Epic3: 'Эпический 3',
  Legendary: 'Легендарный',
};

/** Слоты выгрузки на словарь слотов справочника. */
export const TL_SLOT_TO_RU: Record<string, string> = {
  Weapon: 'Оружие',
  Head: 'Голова',
  Chest: 'Нагрудник',
  Legs: 'Поножи',
  Belt: 'Пояс',
  Hands: 'Перчатки',
  Feet: 'Сапоги',
  Necklace: 'Ожерелье',
  Ring: 'Кольцо',
  Bracelet: 'Браслет',
  Cape: 'Плащ',
  Earring: 'Серьги',
};

/** Архибоссы TL, по именам которых в выгрузке определяется архибосс-оружие. */
export const TL_ARCHBOSS_NAMES = [
  'белландир',
  'тевент',
  'ковазан',
  'калант',
  'морока',
  'морукай',
  'адентус',
  'джанарот',
] as const;

/** Оружие Архибоссов (решение 21/#208): оружие и имя содержит имя босса. */
export function isTlArchboss(slot: string | null, name: string): boolean {
  if (slot !== 'Оружие') return false;
  const lower = name.toLowerCase();
  return TL_ARCHBOSS_NAMES.some((boss) => lower.includes(boss));
}

const TIER_ORDER: Record<string, number> = { T1: 1, T2: 2, T3: 3 };

/**
 * Выгрузка и справочник используют одинаковую нормализацию названия.
 * Из повторов остаётся версия с высшим тиром, при равных — первая.
 */
export function dedupeTlItems<T extends { name: string; tier: string | null }>(
  items: readonly T[],
): T[] {
  const byName = new Map<string, T>();
  for (const item of items) {
    const key = normalizeTlName(item.name);
    const prev = byName.get(key);
    const rank = TIER_ORDER[item.tier ?? ''] ?? 0;
    const prevRank = prev ? (TIER_ORDER[prev.tier ?? ''] ?? 0) : -1;
    if (!prev || rank > prevRank) byName.set(key, item);
  }
  return [...byName.values()];
}

/**
 * Нормализация названия для сопоставления выгрузки с базой: регистр и «ё»
 * не важны, пробелы схлопываются. Прода/дев-записи заводились руками —
 * «Панцирные сапоги Ордена крови» и «…ордена крови» это один предмет.
 */
export function normalizeTlName(name: string): string {
  return name.trim().toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean).join(' ');
}

/**
 * Сопоставление строк выгрузки с существующими записями справочника
 * по нормализованному названию. Совпавшая запись обновляется по её id —
 * id и написание названия сохраняются, на них завязаны лоты аукциона.
 * При повторах в базе побеждает первая запись.
 */
export function matchTlSeedItems<T extends { name: string }>(
  items: readonly T[],
  existing: readonly { id: string; name: string }[],
): { matched: { seed: T; existingId: string }[]; unmatched: T[] } {
  const byName = new Map<string, string>();
  for (const row of existing) {
    const key = normalizeTlName(row.name);
    if (key && !byName.has(key)) byName.set(key, row.id);
  }
  const matched: { seed: T; existingId: string }[] = [];
  const unmatched: T[] = [];
  for (const seed of items) {
    const existingId = byName.get(normalizeTlName(seed.name));
    if (existingId) matched.push({ seed, existingId });
    else unmatched.push(seed);
  }
  return { matched, unmatched };
}

/** tlStats предмета по выгрузке; выбрасывает ошибку, если структура битая. */
export function tlItemStatsFromSeed(item: TlSeedItem): TlItemStats {
  return tlItemStatsSchema.parse({
    requiredLevel: item.requiredLevel ?? null,
    baseStats: item.baseStats ?? {},
    baseStatsMax: item.baseStatsMax ?? {},
    extraStats: item.extraStats ?? {},
    extraStatsMax: item.extraStatsMax ?? {},
    enchantMaxLevel: item.enchantMaxLevel ?? null,
    specialPerk: item.specialPerk
      ? {
          name: item.specialPerk.name,
          iconPath: item.specialPerk.iconPath ?? null,
          description: item.specialPerk.description,
        }
      : null,
    setName: item.setName ?? null,
    setBonuses: (item.setBonuses ?? []).map((bonus) => ({
      pieces: bonus.pieces,
      stats: bonus.stats ?? [],
      passives: bonus.passives ?? [],
    })),
  });
}
