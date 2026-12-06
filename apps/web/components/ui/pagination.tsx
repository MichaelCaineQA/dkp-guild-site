'use client';

import type { ReactNode } from 'react';
import { pageCount, pageRange } from '@dkp/shared';
import { Button } from './controls';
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
  pageStarts?: readonly number[];
  onChange: (offset: number) => void;
  /** Название списка: навигация объявляется как «Страницы: <список>». */
  label: string;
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
  pageStarts,
  onChange,
  label,
  hideOnSinglePage = false,
  anchorId,
  disabled = false,
}: PaginationProps) {
  const pages = pageStarts?.length ?? pageCount(total, limit);
  if (hideOnSinglePage && pages <= 1) return null;
  const index = pageStarts?.indexOf(offset) ?? Math.floor(offset / limit);
  const next = pageStarts ? pageStarts[index + 1] : offset + limit;
  const previous = pageStarts?.[index - 1] ?? Math.max(0, offset - limit);
  const { from, to } = pageStarts
    ? { from: offset + 1, to: next ?? total }
    : pageRange(offset, limit, total);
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
          : `${from}–${to} из ${total} · Страница ${index + 1} из ${pages}`}
      </span>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={disabled || offset === 0} onClick={() => move(previous)}>
          <span aria-hidden="true">← </span>Назад
        </Button>
        <Button
          disabled={disabled || next === undefined || next >= total}
          onClick={() => {
            if (next !== undefined) move(next);
          }}
        >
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
