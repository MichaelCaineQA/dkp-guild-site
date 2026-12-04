'use client';

import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';

/**
 * Общий вид вкладок проекта: контейнер и пункт. Им пользуются ссылки
 * «Состава гильдии» (RosterTabs) и переключатели панелей (PanelTabs, #387).
 * Активный пункт подсвечен мягким акцентом; при смене подсветка переходит
 * коротким плавным переходом, а при системной настройке уменьшенного
 * движения — сразу.
 */
export const TABS_CONTAINER_CLASS =
  'flex w-fit max-w-full flex-wrap gap-1 rounded-xl border border-line bg-surface-elevated p-1';
export const TABS_ITEM_CLASS =
  'inline-flex min-h-11 items-center justify-center rounded-lg px-4 py-1.5 text-sm font-semibold transition-all duration-200 ease-out focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none motion-reduce:transition-none md:min-h-0';
/** Подсветка активного пункта и обычное состояние. */
export function tabsItemStateClass(active: boolean): string {
  return active ? 'bg-accent-soft text-accent shadow-sm' : 'text-secondary hover:text-primary';
}

/**
 * Вкладки-переключатели внутри экрана: активный пункт подсвечен, список
 * прокручивается горизонтально на узком экране, фокус и выбор — стрелками
 * влево/вправо (roving tabindex). Содержимое панели рендерит экран
 * с role="tabpanel" и aria-labelledby по id вкладки.
 */
export interface TabItem<K extends string> {
  key: K;
  label: string;
}

/** Вкладка после клавиши перемещения (влево/вправо с обходом по кругу, Home, End). */
export function tabKeyAfter<K extends string>(
  keys: readonly K[],
  current: K,
  key: string,
): K | null {
  const index = keys.indexOf(current);
  switch (key) {
    case 'ArrowRight':
      return keys[(index + 1) % keys.length] ?? null;
    case 'ArrowLeft':
      return keys[(index - 1 + keys.length) % keys.length] ?? null;
    case 'Home':
      return keys[0] ?? null;
    case 'End':
      return keys[keys.length - 1] ?? null;
    default:
      return null;
  }
}

export function Tabs<K extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  /** aria-label для списка вкладок. */
  label: string;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = tabKeyAfter(
      items.map((item) => item.key),
      value,
      event.key,
    );
    if (next === null) return;
    event.preventDefault();
    onChange(next);
    requestAnimationFrame(() => {
      document.getElementById(`tab-${next}`)?.focus();
    });
  };
  return (
    <div
      role="tablist"
      aria-label={label}
      className="mb-4 flex gap-1 overflow-x-auto pb-1"
      onKeyDown={onKeyDown}
    >
      {items.map((item) => {
        const active = item.key === value;
        return (
          <button
            key={item.key}
            id={`tab-${item.key}`}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.key)}
            className={`min-h-11 whitespace-nowrap rounded-lg px-4 py-1.5 text-sm font-medium md:min-h-0 ${
              active
                ? 'bg-accent text-accent-contrast'
                : 'border border-line bg-surface text-primary hover:bg-surface-muted'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Вкладки-переключатели панелей в общем контейнере (#387) — тот же вид,
 * что у вкладок «Состава гильдии». Tab входит в список на выбранной вкладке,
 * стрелки влево/вправо, Home и End выбирают другую вкладку и переводят фокус
 * (roving tabindex). Выбранное состояние сообщает aria-selected; каждая
 * вкладка указывает на свою панель (aria-controls), панель названа вкладкой
 * (aria-labelledby). Содержимое есть только у выбранной панели — остальные
 * пусты и скрыты.
 */
export function PanelTabs<K extends string>({
  items,
  value,
  onChange,
  label,
  children,
}: {
  items: TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  /** aria-label для списка вкладок. */
  label: string;
  /** Содержимое выбранной панели; аргумент — выбранная вкладка. */
  children: (key: K) => ReactNode;
}) {
  // id уникальны для каждого списка: на экране могут быть вложенные вкладки.
  const id = useId();
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = tabKeyAfter(
      items.map((item) => item.key),
      value,
      event.key,
    );
    if (next === null) return;
    event.preventDefault();
    onChange(next);
    // Кнопка та же, меняется только tabindex — фокус ставим сразу.
    tabs.current[items.findIndex((item) => item.key === next)]?.focus();
  };

  return (
    <>
      <div role="tablist" aria-label={label} className={TABS_CONTAINER_CLASS} onKeyDown={onKeyDown}>
        {items.map((item, index) => {
          const active = item.key === value;
          return (
            <button
              key={item.key}
              ref={(node) => {
                tabs.current[index] = node;
              }}
              id={`tab-${id}-${item.key}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`panel-${id}-${item.key}`}
              tabIndex={active ? 0 : -1}
              onClick={() => onChange(item.key)}
              className={`${TABS_ITEM_CLASS} ${tabsItemStateClass(active)}`}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      {items.map((item) => {
        const active = item.key === value;
        return (
          <div
            key={item.key}
            role="tabpanel"
            id={`panel-${id}-${item.key}`}
            aria-labelledby={`tab-${id}-${item.key}`}
            className={active ? 'mt-4' : undefined}
            hidden={!active}
          >
            {active && children(item.key)}
          </div>
        );
      })}
    </>
  );
}
