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
  "бел'адир",
  'тевент',
  'браук',
  'корди',
  'делуз нуа',
  'делуз ноа',
] as const;

/** Классификация по правилам #432. «Ноа» — написание в игровой выгрузке. */
export function isTlArchboss(slot: string | null, name: string, rarity: string | null): boolean {
  if ((slot !== 'Оружие' && slot !== 'WEAPON') || rarity === 'Легендарный') return false;
  const normalized = name.toLowerCase().replace(/[’‘ʼ]/g, "'");
  return TL_ARCHBOSS_NAMES.some((boss) => normalized.includes(boss));
}

const TIER_ORDER: Record<string, number> = { T1: 1, T2: 2, T3: 3 };

/** Суффикс id копии записи из t3-beta-выгрузки: `<id>_t3beta` (issue #427). */
export const TL_BETA_ID_SUFFIX = '_t3beta';

/**
 * Копия записи из t3-beta-выгрузки: в игре это тот же предмет (одна иконка,
 * тир, слот и редкость), но другое название и иногда правка характеристик.
 */
export function isTlBetaCopy(gameId: string): boolean {
  return gameId.endsWith(TL_BETA_ID_SUFFIX);
}

/** id записи источника — без суффикса beta-копии. */
export function tlSourceId(gameId: string): string {
  return isTlBetaCopy(gameId) ? gameId.slice(0, -TL_BETA_ID_SUFFIX.length) : gameId;
}

type TlSeedRow = { gameId: string; name: string; tier: string | null };

/** Одна запись источника выгрузки — один предмет справочника. */
export interface TlSeedGroup<T> {
  /**
   * Основная строка — действующая версия предмета (без суффикса beta-копии):
   * её названием создаётся новая запись, её характеристики попадают в тултип.
   */
  primary: T;
  /** Нормализованные названия всех вариантов, первое — основное. */
  names: string[];
}

/** Действующая строка важнее beta-копии, затем высший тир; при равных — первая в выгрузке. */
function tlPrimaryRank(row: TlSeedRow): number {
  return (isTlBetaCopy(row.gameId) ? 0 : 10) + (TIER_ORDER[row.tier ?? ''] ?? 0);
}

/**
 * Выгрузка и справочник используют одинаковую нормализацию названия.
 * Одну запись источника образуют строки с одним id и повторы названия
 * (регистр, пробелы и «ё» не важны). В выгрузке t3-beta у 150 записей есть
 * копия с суффиксом `_t3beta`: тот же предмет под вторым названием, и
 * прежний импорт заводил под него отдельную строку справочника (#427).
 */
export function groupTlSeedItems<T extends TlSeedRow>(items: readonly T[]): TlSeedGroup<T>[] {
  interface Bucket {
    rows: { row: T; index: number }[];
  }
  const buckets: Bucket[] = [];
  const byName = new Map<string, Bucket>();
  const bySource = new Map<string, Bucket>();

  items.forEach((row, index) => {
    const nameKey = normalizeTlName(row.name);
    const nameHit = nameKey ? byName.get(nameKey) : undefined;
    const sourceHit = bySource.get(tlSourceId(row.gameId));
    const target = nameHit ?? sourceHit ?? { rows: [] };
    if (!nameHit && !sourceHit) buckets.push(target);
    if (sourceHit && sourceHit !== target) {
      // Название и id вывели на разные группы (цепочка) — это одна запись.
      target.rows.push(...sourceHit.rows);
      buckets.splice(buckets.indexOf(sourceHit), 1);
    }
    target.rows.push({ row, index });
    for (const { row: item } of target.rows) {
      const key = normalizeTlName(item.name);
      if (key) byName.set(key, target);
      bySource.set(tlSourceId(item.gameId), target);
    }
  });

  return buckets.map((bucket) => {
    const rows = [...bucket.rows].sort((a, b) => a.index - b.index);
    const primary = rows.reduce((best, entry) =>
      tlPrimaryRank(entry.row) > tlPrimaryRank(best.row) ? entry : best,
    ).row;
    // Основное название — первое, остальные в порядке выгрузки.
    const primaryName = normalizeTlName(primary.name);
    const names: string[] = primaryName ? [primaryName] : [];
    for (const { row } of rows) {
      const key = normalizeTlName(row.name);
      if (key && !names.includes(key)) names.push(key);
    }
    return { primary, names };
  });
}

/** Только основные строки: по одной на запись источника. */
export function dedupeTlItems<T extends TlSeedRow>(items: readonly T[]): T[] {
  return groupTlSeedItems(items).map((group) => group.primary);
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
 * Сопоставление записей источника с существующими записями справочника
 * по любому из названий записи. Совпавшая запись обновляется по её id —
 * id и написание названия сохраняются, на них завязаны лоты аукциона;
 * под каким из названий запись заведена, не важно. При повторах в базе
 * побеждает первая запись.
 *
 * Запись выгрузки, под названиями которой в справочнике стоит несколько
 * разных записей, — дубль (#427): импорт её пропускает и сообщает, потому
 * что выбор оставляемой записи и перенос лотов и желаемых предметов —
 * решение за офицерами, а не за сидом.
 */
export function matchTlSeedItems<T extends { name: string }>(
  groups: readonly TlSeedGroup<T>[],
  existing: readonly { id: string; name: string }[],
): {
  matched: { seed: T; existingId: string }[];
  unmatched: T[];
  duplicates: { seed: T; existingIds: string[] }[];
} {
  const byName = new Map<string, string>();
  for (const row of existing) {
    const key = normalizeTlName(row.name);
    if (key && !byName.has(key)) byName.set(key, row.id);
  }
  const matched: { seed: T; existingId: string }[] = [];
  const unmatched: T[] = [];
  const duplicates: { seed: T; existingIds: string[] }[] = [];
  for (const { primary, names } of groups) {
    const hits = [...new Set(names.map((name) => byName.get(name)))].filter(
      (id): id is string => id !== undefined,
    );
    if (hits.length === 0) unmatched.push(primary);
    else if (hits.length === 1) matched.push({ seed: primary, existingId: hits[0] });
    else duplicates.push({ seed: primary, existingIds: hits });
  }
  return { matched, unmatched, duplicates };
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
