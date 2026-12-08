'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { tlDescriptionText, tlSetBonusLines, tlStatLines, type ItemDetail } from '@dkp/shared';
import { api } from '../../lib/api';

/**
 * Тултип предмета при наведении (импорт игрового каталога TL,
 * prisma/seed-items.ts): иконка, редкость, тир, слот, характеристики
 * одним списком, спец.перк и сет-бонусы. Данные лениво грузятся
 * GET /items/:id при первом показе и кэшируются на страницу.
 *
 * Характеристики показываются как в игре (issue #429): урон оружия —
 * диапазоном, значения — в игровых единицах, подписи — терминами игры;
 * строки собирают `tlStatLines` и `tlSetBonusLines` в @dkp/shared.
 *
 * У предметов, созданных офицерами вручную (без tlStats), тултип
 * показывает только справочные поля — как раньше.
 */

/** Цвет названия по редкости; незнакомая редкость — нейтральный. */
export const ITEM_RARITY_COLORS: Record<string, string> = {
  Обычный: '#9aa0a6',
  Необычный: '#6fbf5f',
  Редкий: '#4aa8ff',
  'Редкий 2': '#4aa8ff',
  'Эпический 1': '#a86fe0',
  'Эпический 2': '#c85ae8',
  'Эпический 3': '#e84fd0',
  Легендарный: '#f2a63c',
};

const detailCache = new Map<string, ItemDetail>();
const detailInFlight = new Map<string, Promise<ItemDetail>>();

function loadDetail(itemId: string): Promise<ItemDetail> {
  const cached = detailCache.get(itemId);
  if (cached) return Promise.resolve(cached);
  let inFlight = detailInFlight.get(itemId);
  if (!inFlight) {
    inFlight = api<ItemDetail>(`/items/${itemId}`)
      .then((detail) => {
        detailCache.set(itemId, detail);
        return detail;
      })
      .finally(() => {
        detailInFlight.delete(itemId);
      });
    detailInFlight.set(itemId, inFlight);
  }
  return inFlight;
}

/** Сброс кэша карточек — для тестов. */
export function clearItemTooltipCache(): void {
  detailCache.clear();
  detailInFlight.clear();
}

export function ItemTooltip({
  itemId,
  children,
  className,
}: {
  itemId: string;
  /** Имя предмета (или что угодно) — триггер наведения. */
  children: ReactNode;
  className?: string;
}) {
  const [detail, setDetail] = useState<ItemDetail | null>(() => detailCache.get(itemId) ?? null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLSpanElement>(null);
  const tooltip = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const anchor = trigger.current;
    const panel = tooltip.current;
    if (!open || !anchor || !panel) return;

    const position = () => {
      const bounds = anchor.getBoundingClientRect();
      const left = Math.max(8, Math.min(bounds.left, window.innerWidth - panel.offsetWidth - 8));
      const below = bounds.bottom + 4;
      const top =
        below + panel.offsetHeight <= window.innerHeight - 8
          ? below
          : Math.max(8, bounds.top - panel.offsetHeight - 4);
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
    };

    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open, detail, failed]);

  const show = () => {
    if (timer.current) clearTimeout(timer.current);
    // Небольшая задержка, чтобы провод мышью по списку не сыпал запросами.
    timer.current = setTimeout(() => {
      setFailed(false);
      setOpen(true);
      loadDetail(itemId)
        .then(setDetail)
        .catch(() => setFailed(true));
    }, 150);
  };

  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    setOpen(false);
  };

  const statLines = detail?.tlStats ? tlStatLines(detail.tlStats) : [];

  return (
    <span
      ref={trigger}
      className={`inline-block ${className ?? ''}`}
      onMouseEnter={show}
      onMouseLeave={() => {
        if (!trigger.current?.contains(document.activeElement)) hide();
      }}
      onFocus={show}
      onBlur={hide}
      onClick={show}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          hide();
        }
      }}
    >
      <span
        tabIndex={0}
        className="cursor-help underline decoration-dotted decoration-(--border) underline-offset-4 outline-none focus-visible:underline"
      >
        {children}
      </span>
      {open && (
        <span
          ref={tooltip}
          role="tooltip"
          className="pointer-events-none fixed z-50 flex max-h-[calc(100dvh-1rem)] w-72 max-w-[calc(100vw-1rem)] flex-col gap-2 overflow-hidden rounded-xl border border-line-subtle bg-surface-elevated p-3 text-left text-xs text-primary shadow-glow-purple"
        >
          {detail ? (
            <>
              <span className="flex items-center gap-2">
                {detail.iconPath && (
                  <img
                    src={detail.iconPath}
                    alt=""
                    width={40}
                    height={40}
                    className="size-10 shrink-0 object-contain"
                  />
                )}
                <span
                  className="font-semibold"
                  style={{
                    color: ITEM_RARITY_COLORS[detail.rarity ?? ''] ?? 'var(--color-primary)',
                  }}
                >
                  {detail.name}
                </span>
              </span>
              <span className="text-secondary">
                {[detail.rarity, detail.tier, detail.slot, detail.isArchboss ? 'Архибосс' : null]
                  .filter(Boolean)
                  .join(' · ')}
                {detail.tlStats?.requiredLevel ? ` · ур. ${detail.tlStats.requiredLevel}` : ''}
              </span>
              {statLines.length > 0 && (
                <span className="flex flex-col gap-0.5 border-t border-(--border) pt-1.5">
                  <span className="font-medium">
                    Характеристики
                    {detail.tlStats?.enchantMaxLevel
                      ? ` (без заточки → +${detail.tlStats.enchantMaxLevel})`
                      : ''}
                  </span>
                  {statLines.map((line) => (
                    <span key={line.key} className="flex justify-between gap-2">
                      <span className="text-secondary">{line.label}</span>
                      <span className="tabular-nums">
                        {line.value}
                        {line.max ? ` → ${line.max}` : ''}
                      </span>
                    </span>
                  ))}
                </span>
              )}
              {detail.tlStats?.specialPerk && (
                <span className="flex flex-col gap-0.5 border-t border-(--border) pt-1.5">
                  <span className="font-medium text-accent">{detail.tlStats.specialPerk.name}</span>
                  <span className="whitespace-pre-line text-secondary">
                    {tlDescriptionText(detail.tlStats.specialPerk.description)}
                  </span>
                </span>
              )}
              {detail.tlStats?.setName && (
                <span className="flex flex-col gap-1 border-t border-(--border) pt-1.5">
                  <span className="font-medium">Сет: {detail.tlStats.setName}</span>
                  {detail.tlStats.setBonuses.map((bonus) => {
                    const lines = tlSetBonusLines(bonus);
                    return (
                      <span key={bonus.pieces} className="flex flex-col gap-0.5">
                        <span className="text-secondary">{bonus.pieces} шт.:</span>
                        {lines.stats.map((stat) => (
                          <span key={stat.key} className="flex justify-between gap-2">
                            <span className="text-secondary">{stat.label}</span>
                            <span className="tabular-nums">{stat.value}</span>
                          </span>
                        ))}
                        {lines.passives.map((passive, index) => (
                          <span key={`${passive.name}-${index}`} className="whitespace-pre-line">
                            <span className="font-medium text-accent">{passive.name}.</span>{' '}
                            <span className="text-secondary">{passive.description}</span>
                          </span>
                        ))}
                      </span>
                    );
                  })}
                </span>
              )}
            </>
          ) : (
            <span className="text-secondary">
              {failed ? 'Не удалось загрузить предмет' : 'Загрузка предмета…'}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
