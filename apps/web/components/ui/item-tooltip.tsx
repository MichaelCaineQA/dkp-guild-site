'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { TL_STAT_LABELS, formatTraitKey, formatTlStatValue, type ItemDetail } from '@dkp/shared';
import { api } from '../../lib/api';

/**
 * Тултип предмета при наведении (импорт игрового каталога TL,
 * prisma/seed-items.ts): иконка, редкость, тир, слот, базовые
 * характеристики, спец.перк и сет-бонусы. Данные лениво грузятся
 * GET /items/:id при первом показе и кэшируются на страницу.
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
    inFlight = api<ItemDetail>(`/items/${itemId}`).then((detail) => {
      detailCache.set(itemId, detail);
      detailInFlight.delete(itemId);
      return detail;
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
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const show = () => {
    if (timer.current) clearTimeout(timer.current);
    // Небольшая задержка, чтобы провод мышью по списку не сыпал запросами.
    timer.current = setTimeout(() => {
      setOpen(true);
      loadDetail(itemId)
        .then(setDetail)
        .catch(() => {
          /* ошибка загрузки — тултип остаётся пустым, без падения страницы */
        });
    }, 150);
  };

  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    setOpen(false);
  };

  return (
    <span
      className={`relative inline-block ${className ?? ''}`}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
    >
      <span
        tabIndex={0}
        className="cursor-help underline decoration-dotted decoration-(--border) underline-offset-4 outline-none focus-visible:underline"
      >
        {children}
      </span>
      {open && (
        <span
          role="tooltip"
          className="absolute left-0 top-full z-50 mt-1 flex w-72 flex-col gap-2 rounded-xl border border-line-subtle bg-surface-elevated p-3 text-left text-xs text-primary shadow-glow-purple"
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
              {detail.tlStats && Object.keys(detail.tlStats.baseStats).length > 0 && (
                <span className="flex flex-col gap-0.5">
                  {Object.entries(detail.tlStats.baseStats).map(([key, value]) => {
                    const max = detail.tlStats?.baseStatsMax?.[key];
                    return (
                      <span key={key} className="flex justify-between gap-2">
                        <span className="text-secondary">
                          {TL_STAT_LABELS[key] ?? formatTraitKey(key)}
                        </span>
                        <span className="tabular-nums">
                          {formatTlStatValue(key, value)}
                          {max != null && max !== value ? ` → ${formatTlStatValue(key, max)}` : ''}
                        </span>
                      </span>
                    );
                  })}
                </span>
              )}
              {detail.tlStats && Object.keys(detail.tlStats.extraStats).length > 0 && (
                <span className="flex flex-col gap-0.5 border-t border-(--border) pt-1.5">
                  <span className="font-medium">
                    Свойства
                    {detail.tlStats.enchantMaxLevel
                      ? ` (без заточки → +${detail.tlStats.enchantMaxLevel})`
                      : ''}
                  </span>
                  {Object.entries(detail.tlStats.extraStats).map(([key, value]) => {
                    const max = detail.tlStats?.extraStatsMax?.[key];
                    return (
                      <span key={key} className="flex justify-between gap-2">
                        <span className="text-secondary">
                          {TL_STAT_LABELS[key] ?? formatTraitKey(key)}
                        </span>
                        <span className="tabular-nums">
                          {formatTlStatValue(key, value)}
                          {max != null && max !== value ? ` → ${formatTlStatValue(key, max)}` : ''}
                        </span>
                      </span>
                    );
                  })}
                </span>
              )}
              {detail.tlStats?.specialPerk && (
                <span className="flex flex-col gap-0.5 border-t border-(--border) pt-1.5">
                  <span className="font-medium text-accent">{detail.tlStats.specialPerk.name}</span>
                  <span className="text-secondary">{detail.tlStats.specialPerk.description}</span>
                </span>
              )}
              {detail.tlStats?.setName && (
                <span className="flex flex-col gap-1 border-t border-(--border) pt-1.5">
                  <span className="font-medium">Сет: {detail.tlStats.setName}</span>
                  {detail.tlStats.setBonuses.map((bonus) => (
                    <span key={bonus.pieces} className="flex flex-col gap-0.5">
                      <span className="text-secondary">{bonus.pieces} шт.:</span>
                      {bonus.stats.map((stat) => (
                        <span key={stat.type} className="flex justify-between gap-2">
                          <span className="text-secondary">
                            {TL_STAT_LABELS[stat.type] ?? formatTraitKey(stat.type)}
                          </span>
                          <span className="tabular-nums">
                            +{stat.value.toLocaleString('ru-RU')}
                          </span>
                        </span>
                      ))}
                      {bonus.passives.map((passive) => (
                        <span key={passive.name} className="text-secondary">
                          {passive.name}: {passive.description}
                        </span>
                      ))}
                    </span>
                  ))}
                </span>
              )}
            </>
          ) : (
            <span className="text-secondary">Загрузка предмета…</span>
          )}
        </span>
      )}
    </span>
  );
}
