'use client';

import type { ReactNode } from 'react';
import { pageCount, pageRange } from '@dkp/shared';
import { Button, Field, Select } from './controls';
import { ErrorText } from './layout';

/**
 * Навигация по страницам списка (issue #389) — единая для всех длинных
 * списков сайта. Ставится под списком. Кнопки — обычные кнопки: доступны
 * с клавиатуры, на границах недоступны. На телефоне переносятся на свою
 * строку и сохраняют цель касания.
 */
export interface PaginationProps {
  offset: number;
  limit: number;
  /** Общее число строк под фильтрами. */
  total: number;
  onChange: (offset: number) => void;
  /** Название списка: навигация объявляется как «Страницы: <список>». */
  label: string;
  /** Вариант с выбором размера страницы (аудит: 10 / 50 / 100 — план 2.9). */
  pageSizeOptions?: readonly number[];
  onLimitChange?: (limit: number) => void;
  /** Не показывать навигацию, когда всё помещается на одну страницу. */
  hideOnSinglePage?: boolean;
  /**
   * id карточки списка (Card с focusAnchor): после смены страницы к ней
   * возвращаются фокус и прокрутка — читатель не остаётся внизу нового списка.
   */
  anchorId?: string;
  /** Блокировка кнопок на время действия со списком. */
  disabled?: boolean;
}

export function Pagination({
  offset,
  limit,
  total,
  onChange,
  label,
  pageSizeOptions,
  onLimitChange,
  hideOnSinglePage = false,
  anchorId,
  disabled = false,
}: PaginationProps) {
  const pages = pageCount(total, limit);
  if (hideOnSinglePage && pages <= 1) return null;
  const { from, to } = pageRange(offset, limit, total);
  const move = (next: number) => {
    // Список мог закончиться на границе: фокус уходит с кнопки, которая вот-вот станет недоступной.
    if (anchorId) document.getElementById(anchorId)?.focus();
    onChange(next);
  };
  return (
    <nav
      aria-label={`Страницы: ${label}`}
      className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-text-secondary"
    >
      <span aria-live="polite" className="tabular-nums">
        {total === 0
          ? 'Записей нет'
          : `${from}–${to} из ${total} · Страница ${Math.floor(offset / limit) + 1} из ${pages}`}
      </span>
      <div className="flex flex-wrap items-center gap-3">
        {pageSizeOptions && onLimitChange && (
          <Field label="Записей на странице">
            <Select value={limit} onChange={(event) => onLimitChange(Number(event.target.value))}>
              {pageSizeOptions.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Button
          disabled={disabled || offset === 0}
          onClick={() => move(Math.max(0, offset - limit))}
        >
          <span aria-hidden="true">← </span>Назад
        </Button>
        <Button disabled={disabled || offset + limit >= total} onClick={() => move(offset + limit)}>
          Далее<span aria-hidden="true"> →</span>
        </Button>
      </div>
    </nav>
  );
}

/** Ошибка загрузки списка с повтором: та же страница перезапрашивается. */
export function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3">
      <ErrorText>{message}</ErrorText>
      {onRetry && <Button onClick={onRetry}>Повторить</Button>}
    </div>
  );
}

/**
 * Начало списка, когда карточка целиком не годится как якорь (список внутри
 * окна или среди других блоков): Pagination с тем же anchorId после смены
 * страницы возвращает сюда фокус и прокрутку.
 */
export function PageAnchor({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div id={id} tabIndex={-1} className="scroll-mt-24">
      {children}
    </div>
  );
}
