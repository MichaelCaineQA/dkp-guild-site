'use client';

import { useMemo } from 'react';
import type { ReactNode } from 'react';
import type { WeekEvent } from '@dkp/shared';
import {
  EVENT_PARTICIPATION_LABELS,
  EVENT_STATUS_LABELS,
  formatEventTimeRange,
  isPastEvent,
} from '@dkp/shared';
import { useClientPage } from '../../lib/pagination';
import { Button } from './controls';
import { Badge } from './data';
import { Pagination } from './pagination';
import type { DashboardEvent } from '@dkp/shared';
/** Метка режима участия для добровольных ивентов (#354). */
export function ParticipationBadge({ event }: { event: DashboardEvent }) {
  if (event.participation !== 'VOLUNTARY') return null;
  return <Badge tone="success">{EVENT_PARTICIPATION_LABELS.VOLUNTARY}</Badge>;
}
/**
 * Список событий месяца на телефоне (вместо сетки дней): по времени, страницами
 * (#389); смена месяца открывает первую страницу.
 */
export function MobileCalendarList({
  events,
  onSelect,
  monthKey,
}: {
  events: DashboardEvent[];
  onSelect: (event: DashboardEvent) => void;
  /** Ключ месяца: его смена открывает первую страницу списка. */
  monthKey: string;
}) {
  const sorted = useMemo(
    () => [...events].sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt)),
    [events],
  );
  const page = useClientPage(sorted, { resetKey: monthKey });
  return (
    <div
      className="mt-3 flex flex-col gap-2 sm:hidden"
      aria-label="События месяца"
      id="month-events"
      tabIndex={-1}
    >
      {events.length === 0 && <p>В этом месяце нет событий.</p>}
      {page.rows.map((event) => (
        <button
          key={event.id}
          type="button"
          onClick={() => onSelect(event)}
          className={`w-full rounded-lg border border-line bg-surface p-3 text-left ${isPastEvent(event, new Date()) ? 'opacity-60' : ''}`}
        >
          <span className="block text-xs text-secondary">
            {new Date(event.startsAt).toLocaleString('ru-RU', {
              day: 'numeric',
              month: 'long',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
          <span className="block break-words font-medium">
            {event.name || event.eventTypeName} <ParticipationBadge event={event} />
          </span>
          <span className="block text-xs text-secondary">РЛ: {event.raidLeadName}</span>
        </button>
      ))}
      <Pagination
        {...page.pagination}
        label="События месяца"
        hideOnSinglePage
        anchorId="month-events"
      />
    </div>
  );
}
export function ScheduleColumns({ list, detail }: { list: ReactNode; detail: ReactNode }) {
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <div className="min-w-0">{list}</div>
      {detail && <div className="min-w-0">{detail}</div>}
    </div>
  );
}
/**
 * Сетка недельного расписания дашборда (issue #203): на компьютере семь
 * колонок пн–вс, на телефоне дневные блоки идут одной колонкой.
 */
export function WeekScheduleGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-2 md:grid-cols-7">{children}</div>;
}
/** Колонка одного дня недели; текущий день выделен рамкой акцентного цвета. */
export function WeekScheduleDay({
  header,
  today,
  children,
}: {
  header: string;
  today: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={header}
      className={`flex min-w-0 flex-col gap-2 rounded-lg border p-2 ${
        today ? 'border-accent bg-accent-soft/40' : 'border-line bg-surface'
      }`}
    >
      <h3 className={`text-sm font-semibold ${today ? 'text-accent' : 'text-secondary'}`}>
        {header}
      </h3>
      {children}
    </div>
  );
}
/**
 * Плитка события недельного расписания (issue #203): только название,
 * интервал времени и плата ДКП; прошедшие приглушены.
 */
export function WeekScheduleEventButton({
  event,
  past,
  onClick,
}: {
  event: DashboardEvent;
  past: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full min-w-0 rounded-lg border border-line bg-surface px-2 py-1.5 text-left hover:bg-surface-muted ${
        past ? 'opacity-50' : ''
      }`}
    >
      <span className="block break-words text-sm font-medium">
        {event.name || event.eventTypeName}
      </span>
      <span className="block text-xs text-secondary tabular-nums">
        {formatEventTimeRange(event.startsAt, event.endsAt)}
      </span>
      {event.participation === 'VOLUNTARY' ? (
        <span className="mt-0.5 block">
          <ParticipationBadge event={event} />
        </span>
      ) : (
        <span className="block text-xs tabular-nums">{event.dkpReward} ДКП</span>
      )}
    </button>
  );
}
export function WeekEventButton({
  event,
  selected,
  onSelect,
  onDecline,
}: {
  event: WeekEvent;
  selected: boolean;
  onSelect: () => void;
  onDecline: () => void;
}) {
  // Ждущий подведения итогов (#399) не считается прошедшим: пока управляющий
  // не подведёт итоги, строка остаётся такой же заметной, как идущее событие.
  const past = isPastEvent(event, new Date());
  // Цветная полоса слева по статусу ивента (как на референсе расписания)
  const statusBar: Record<string, string> = {
    PLANNED: 'shadow-[inset_3px_0_0_0_var(--status-warning)]',
    RUNNING: 'shadow-[inset_3px_0_0_0_var(--accent-cyan)]',
    // Рейд состоялся, итоги ждут управляющего
    FINALIZING: 'shadow-[inset_3px_0_0_0_var(--status-success)]',
    CANCELLED: 'shadow-[inset_3px_0_0_0_var(--text-muted)]',
  };
  const statusBadge: Record<string, 'success' | 'accent' | 'warning' | 'neutral'> = {
    PLANNED: 'warning',
    RUNNING: 'accent',
    FINALIZING: 'success',
    CANCELLED: 'neutral',
  };
  const statusLabel: Record<string, string> = EVENT_STATUS_LABELS;
  return (
    <div>
      <button
        type="button"
        aria-pressed={selected}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          onSelect();
        }}
        className={`w-full rounded-xl border p-3 pl-4 text-left transition-all hover:border-line-accent hover:bg-surface-hover ${statusBar[event.status] ?? ''} ${selected ? 'border-accent bg-accent-soft ring-1 ring-accent' : 'border-line bg-surface'} ${past ? 'opacity-60' : ''}`}
      >
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-secondary">
            {new Date(event.startsAt).toLocaleTimeString('ru-RU', {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
          <span className="flex items-center gap-1.5">
            <Badge tone={statusBadge[event.status] ?? 'neutral'}>
              {statusLabel[event.status] ?? event.status}
            </Badge>
            <Badge>{event.mode === 'PVE' ? 'PvE' : 'PvP'}</Badge>
            <ParticipationBadge event={event} />
          </span>
        </span>
        <span className="mt-1 block font-semibold">{event.name || event.eventTypeName}</span>
        <span className="mt-1 block text-sm text-secondary">
          РЛ: {event.raidLeadName}
          {event.participation === 'VOLUNTARY' ? '' : ` · ${event.dkpReward} ДКП`}
        </span>
        {event.participation !== 'VOLUNTARY' && (
          <span className="mt-2 block text-sm">
            <span className="font-semibold text-accent tabular-nums">{event.attendingCount}</span>
            <span className="text-secondary">/{event.invitedCount} · пойдут / приглашены</span>
          </span>
        )}
      </button>
      {event.canDecline && (
        <Button className="mt-1" onClick={onDecline}>
          Не приду
        </Button>
      )}
    </div>
  );
}
