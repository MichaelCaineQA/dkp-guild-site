'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { normalizeTlName, sortItemsByRarityDesc, type ItemOption } from '@dkp/shared';
import { ITEM_RARITY_COLORS, ItemTooltip } from './item-tooltip';

/**
 * Пикер предмета справочника (решение владельца от 2026-12-06): поиск по
 * названию с фильтрацией «по вхождению» без учёта регистра и «ё», сортировка
 * по убыванию редкости, строка списка показывает иконку и редкость, при
 * наведении — тултип со свойствами предмета (ItemTooltip).
 *
 * Заменяет нативный <select>, который после импорта каталога TL разросся
 * до 1100+ опций без возможности поиска.
 */

/** Максимум строк в раскрытом списке — остальное ищется по тексту. */
const MAX_OPTIONS = 50;

export function ItemPicker({
  items,
  value,
  onChange,
  ariaLabel,
  selectedName,
  placeholder = 'Выберите предмет…',
  disabled = false,
}: {
  items: ItemOption[];
  /** id выбранного предмета; '' — ничего не выбрано. */
  value: string;
  onChange: (id: string) => void;
  ariaLabel: string;
  /** Подпись сохранённого выбора, если его больше нет среди доступных вариантов. */
  selectedName?: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const selected = items.find((item) => item.id === value) ?? null;
  const displayName = selected?.name ?? selectedName ?? '';
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // Клик мимо пикера закрывает список.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const options = useMemo(() => {
    const query_ = normalizeTlName(query);
    const pool = query_
      ? items.filter((item) => normalizeTlName(item.name).includes(query_))
      : items;
    return sortItemsByRarityDesc(pool);
  }, [items, query]);

  const visible = options.slice(0, MAX_OPTIONS);

  const pick = (item: ItemOption) => {
    onChange(item.id);
    setQuery('');
    setOpen(false);
  };

  return (
    <div ref={root} className="relative w-full">
      <input
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-label={ariaLabel}
        placeholder={placeholder}
        disabled={disabled}
        value={open ? query : displayName}
        onFocus={() => setOpen(true)}
        // Повторный клик по уже сфокусированному полю после выбора — снова
        // открываем список (onFocus при этом не срабатывает).
        onClick={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && open) {
            event.preventDefault();
            if (visible[0]) pick(visible[0]);
          }
          // Esc закрывает только список: preventDefault гасит default-поведение
          // нативного <dialog>, иначе закрылся бы весь диалог лота.
          if (event.key === 'Escape') {
            event.preventDefault();
            setOpen(false);
          }
        }}
        className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-line bg-surface-elevated px-3 py-2 text-base md:min-h-0 md:text-sm"
      />
      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-80 overflow-y-auto rounded-xl border border-line-subtle bg-surface-elevated p-1 shadow-glow-purple"
        >
          {visible.length === 0 ? (
            <div className="px-3 py-2 text-sm text-secondary">Ничего не найдено</div>
          ) : (
            <>
              {visible.map((item) => (
                <div
                  key={item.id}
                  role="option"
                  aria-selected={item.id === value}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    // Field оборачивает пикер в label. Его клик по опции не
                    // должен перемещать фокус и заново открывать список.
                    event.preventDefault();
                    pick(item);
                  }}
                  className="cursor-pointer rounded-lg px-2 py-1.5 hover:bg-surface-muted"
                >
                  <ItemTooltip itemId={item.id}>
                    <span className="flex items-center gap-2">
                      {item.iconPath && (
                        <img
                          src={item.iconPath}
                          alt=""
                          width={20}
                          height={20}
                          className="size-5 shrink-0 object-contain"
                        />
                      )}
                      <span
                        style={{
                          color: ITEM_RARITY_COLORS[item.rarity ?? ''] ?? 'var(--color-primary)',
                        }}
                      >
                        {item.name}
                      </span>
                      {item.rarity && <span className="text-xs text-secondary">{item.rarity}</span>}
                      {item.isArchboss && (
                        <span className="text-xs font-medium text-accent">Архибосс</span>
                      )}
                    </span>
                  </ItemTooltip>
                </div>
              ))}
              {options.length > visible.length && (
                <div className="px-3 py-1.5 text-xs text-secondary">
                  Уточните поиск — показаны первые {MAX_OPTIONS} из {options.length}
                </div>
              )}
            </>
          )}
        </div>
      )}
      {displayName && !open && (
        <div className="mt-1 text-xs text-secondary">
          Выбрано: <span className="font-medium text-primary">{displayName}</span>
          {selected?.rarity ? ` (${selected.rarity})` : ''}
          {selected?.isArchboss ? ' — Архибосс' : ''}{' '}
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              onChange('');
              setQuery('');
            }}
            className="text-accent underline underline-offset-2"
          >
            сбросить
          </button>
        </div>
      )}
    </div>
  );
}
