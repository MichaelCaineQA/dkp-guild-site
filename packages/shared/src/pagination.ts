import { z } from 'zod';

/**
 * Постраничные списки (issue #389). Серверная страница: фильтры и права
 * применяются до среза, сортировка стабильна (последний ключ — id), клиент
 * получает строки и общее их число под фильтрами. Ограниченные наборы
 * (состав ивента, заявки, настройки) режутся на страницы на клиенте.
 */

/** Параметры страницы: limit — сколько строк, offset — сдвиг первой строки. */
export interface PageQuery {
  limit: number;
  offset: number;
}

/** Страница выдачи: entries — строки, total — общее число строк под фильтрами. */
export interface Page<T> {
  entries: T[];
  total: number;
}

/** Поля limit/offset для схемы запроса: limit от 1 до max (по умолчанию def), offset от 0. */
export function paginationFields(max: number, def: number) {
  return {
    limit: z.coerce.number().int().min(1).max(max).default(def),
    offset: z.coerce.number().int().min(0).default(0),
  };
}

/** Число страниц: пустой список — 0 страниц. */
export function pageCount(total: number, limit: number): number {
  return Math.ceil(total / limit);
}

/**
 * Сдвиг существующей страницы: когда последняя строка последней страницы
 * удалена (удаление, отмена, подтверждение выдачи), список откатывается на
 * предыдущую страницу, а не показывает пустую.
 */
export function clampPageOffset(offset: number, total: number, limit: number): number {
  if (total <= 0) return 0;
  const last = Math.floor((total - 1) / limit) * limit;
  return Math.min(Math.max(0, offset), last);
}

/** Нумерация показанных строк «с — по»; для пустой выдачи обе границы 0. */
export function pageRange(
  offset: number,
  limit: number,
  total: number,
): { from: number; to: number } {
  if (offset >= total) return { from: 0, to: 0 };
  return { from: offset + 1, to: Math.min(offset + limit, total) };
}

/** Клиентская страница: срез отсортированного списка. */
export function slicePage<T>(rows: readonly T[], offset: number, limit: number): T[] {
  return rows.slice(offset, offset + limit);
}

/** Диапазон строк одного сегмента: skip — пропустить, take — взять. */
export interface SegmentTake {
  skip: number;
  take: number;
}

/**
 * Окно [offset, offset + limit) полного списка, составленного из двух
 * идущих подряд сегментов (первый — первые firstSize строк). Нужен там, где
 * порядок задан двумя запросами к базе: например, вкладка «Завершённые»
 * аукциона — сначала лоты в ожидании выдачи, затем выданные.
 * Сегмент за пределами окна — null.
 */
export function splitWindow(
  offset: number,
  limit: number,
  firstSize: number,
): { first: SegmentTake | null; second: SegmentTake | null } {
  const firstStart = Math.min(offset, firstSize);
  const firstEnd = Math.min(offset + limit, firstSize);
  const secondStart = Math.max(0, offset - firstSize);
  const secondEnd = Math.max(0, offset + limit - firstSize);
  return {
    first: firstEnd > firstStart ? { skip: firstStart, take: firstEnd - firstStart } : null,
    second: secondEnd > secondStart ? { skip: secondStart, take: secondEnd - secondStart } : null,
  };
}
