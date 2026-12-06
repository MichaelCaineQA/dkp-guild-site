'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { clampPageOffset, pageRange, slicePage, type Page, type PageQuery } from '@dkp/shared';
import { api } from './api';

/** Размер страницы по умолчанию для списков без особых требований. */
export const DEFAULT_PAGE_SIZE = 20;

/**
 * Выбор страницы, общий для клиентской и серверной пагинации (issue #389):
 * смена фильтров или размера страницы открывает первую страницу сразу при
 * отрисовке — без промежуточного запроса со старым сдвигом. Тот же набор
 * фильтров после действий (удаление, отмена, подтверждение) сохраняет страницу.
 */
function usePageOffset(limit: number, resetKey: string) {
  const [state, setState] = useState({ offset: 0, key: resetKey, limit });
  // Условия сменились: сброс закрепляется в состоянии сразу при отрисовке, без
  // лишнего кадра и без памяти о старой странице — возврат к прежним условиям
  // тоже начинается с первой.
  if (state.key !== resetKey || state.limit !== limit) {
    setState({ offset: 0, key: resetKey, limit });
  }
  const requested = state.key === resetKey && state.limit === limit ? state.offset : 0;
  const setOffset = useCallback(
    (next: number) => setState({ offset: next, key: resetKey, limit }),
    [resetKey, limit],
  );
  return { requested, setOffset };
}

export interface ClientPageOptions {
  limit?: number;
  /** Смещения начала страниц для списка с неделимыми группами. */
  pageStarts?: readonly number[];
  /** Строка текущих фильтров и сортировки: смена открывает первую страницу. */
  resetKey?: string;
}

/** Управление для Pagination: подключается через {...page.pagination}. */
export interface PageControl {
  offset: number;
  limit: number;
  total: number;
  pageStarts?: readonly number[];
  onChange: (offset: number) => void;
}

/**
 * Клиентская страница ограниченного набора (состав ивента, заявки, настройки):
 * список уже отсортирован и отфильтрован вызывающим кодом. Когда строк стало
 * меньше (удалена последняя строка последней страницы), показывается
 * существующая страница.
 */
export function useClientPage<T>(
  rows: readonly T[],
  { limit = DEFAULT_PAGE_SIZE, resetKey = '', pageStarts }: ClientPageOptions = {},
) {
  const { requested, setOffset } = usePageOffset(limit, resetKey);
  const groupedPage =
    pageStarts?.findIndex(
      (start, index) => start <= requested && requested < (pageStarts[index + 1] ?? Infinity),
    ) ?? -1;
  const offset = pageStarts?.[groupedPage] ?? clampPageOffset(requested, rows.length, limit);
  const end = pageStarts ? (pageStarts[groupedPage + 1] ?? rows.length) : offset + limit;
  // Без мемо по ссылке на массив: список могли дополнить на месте, а срез
  // копейки стоит — он всегда строится из текущего содержимого.
  const pageRows = slicePage(rows, offset, end - offset);
  const total = rows.length;
  const pagination = useMemo<PageControl>(
    () => ({ offset, limit, total, pageStarts, onChange: setOffset }),
    [offset, limit, total, pageStarts, setOffset],
  );
  return { rows: pageRows, offset, limit, total, setOffset, pagination };
}

export interface PagedQueryOptions {
  /** Адрес страницы; null — запрос не нужен (нет прав или данных для адреса). */
  url: (page: PageQuery) => string | null;
  limit?: number;
  /** Строка фильтров и вкладки: смена открывает первую страницу. */
  resetKey?: string;
}

/**
 * Серверная страница (issue #389): загружает страницу, защищает от гонки
 * (поздний ответ прежней вкладки или фильтра не перезаписывает показанное) и
 * после исчезновения строк запрашивает существующую страницу. Пока идёт
 * повторная загрузка показанного адреса (после действия пользователя),
 * прежняя страница остаётся на экране — список не мигает.
 */
export function usePagedQuery<T>({
  url,
  limit = DEFAULT_PAGE_SIZE,
  resetKey = '',
}: PagedQueryOptions) {
  const { requested, setOffset } = usePageOffset(limit, resetKey);
  const requestUrl = url({ limit, offset: requested });
  const [result, setResult] = useState<{ url: string; page: Page<T> } | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (requestUrl === null) return;
    let active = true;
    let settled = true;
    setPendingUrl(requestUrl);
    setFailedUrl(null);
    api<Page<T>>(requestUrl)
      .then((response) => {
        if (!active) return;
        // Контракт страницы — { entries, total }. Ответ другого формата показывается
        // пустой страницей, а не зацикливает запросы повторной загрузкой.
        const entries = Array.isArray(response?.entries) ? response.entries : [];
        const page = {
          entries,
          total: Number.isFinite(response?.total) ? (response.total as number) : entries.length,
        };
        // Последняя строка страницы удалена — показываем существующую страницу.
        const clamped = clampPageOffset(requested, page.total, limit);
        if (clamped !== requested) {
          settled = false;
          setOffset(clamped);
          return;
        }
        setResult({ url: requestUrl, page });
      })
      .catch(() => {
        if (active) setFailedUrl(requestUrl);
      })
      .finally(() => {
        if (active && settled) setPendingUrl(null);
      });
    return () => {
      active = false;
    };
    // Зависимости — только адрес и версия повторной загрузки: адрес уже
    // содержит фильтры и сдвиг, а колбэк url меняется при каждой отрисовке.
  }, [requestUrl, revision]);

  const page = result?.url === requestUrl ? result.page : null;
  const error = requestUrl !== null && failedUrl === requestUrl;
  // Стабильная функция: на reload подписываются эффекты и хуки действий.
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const pagination = useMemo<PageControl>(
    () => ({ offset: requested, limit, total: page?.total ?? 0, onChange: setOffset }),
    [requested, limit, page, setOffset],
  );
  return {
    page,
    entries: page?.entries ?? EMPTY,
    total: page?.total ?? 0,
    /** Для текущего адреса нет ни данных, ни ошибки. */
    loading: requestUrl !== null && page === null && !error,
    /** Идёт повторная загрузка уже показанной страницы. */
    refreshing: pendingUrl === requestUrl && page !== null,
    error,
    reload,
    offset: requested,
    limit,
    setOffset,
    pagination,
  };
}

const EMPTY: never[] = [];

/** Результат usePagedQuery: передаётся в компонент списка целиком. */
export type PagedResult<T> = ReturnType<typeof usePagedQuery<T>>;

/**
 * Параметры страницы для адреса запроса: `?${pageParams(page)}`. Дополнительные
 * фильтры — вторым аргументом; пустые значения в адрес не попадают.
 */
export function pageParams(
  page: PageQuery,
  extra: Record<string, string | null | undefined> = {},
): URLSearchParams {
  const params = new URLSearchParams({ limit: String(page.limit), offset: String(page.offset) });
  for (const [name, value] of Object.entries(extra)) {
    if (value) params.set(name, value);
  }
  return params;
}

/** Строка «с — по из всего» для показа над списком; пустая выдача — «Записей нет». */
export function pageRangeLabel(offset: number, limit: number, total: number): string {
  const { from, to } = pageRange(offset, limit, total);
  return total === 0 ? 'Записей нет' : `${from}–${to} из ${total}`;
}
