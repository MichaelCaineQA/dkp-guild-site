'use client';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  EVENT_MODES,
  can,
  canCreateEvent,
  canManageEvent,
  getLocalWeekBounds,
  groupEventsByLocalDay,
  isPastEvent,
  localDayKey,
  splitIntoPhaseSegments,
  type DashboardEvent as EventRow,
  type WeekEvent,
  type EventMode,
  type GamePhaseConfig,
} from '@dkp/shared';
import { useSession } from '../../components/session-context';
import { api } from '../../lib/api';
import { useClientPage } from '../../lib/pagination';
import { DeclineEventDialog } from '../../components/event-participation';
import { EventCard } from '../../components/event-card';
import { CreateEventDialog } from '../../components/create-event-dialog';
import {
  Button,
  Card,
  ErrorText,
  Field,
  Muted,
  Page,
  PageHeader,
  Pagination,
  Select,
  ScheduleColumns,
  WeekEventButton,
  MobileCalendarList,
} from '../../components/ui';
interface EventTypeRow {
  id: string;
  name: string;
}
const MODE_LABELS: Record<EventMode, string> = { PVE: 'PvE', PVP: 'PvP' };
const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const weekDayFormat = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
// Тот же порог, что у lg:grid-cols-2 в ScheduleColumns.
const twoColumns = '(min-width: 64rem)';

function subscribeToScheduleWidth(onChange: () => void) {
  const media = window.matchMedia?.(twoColumns);
  media?.addEventListener('change', onChange);
  return () => media?.removeEventListener('change', onChange);
}

function hasTwoScheduleColumns() {
  return window.matchMedia?.(twoColumns).matches ?? true;
}

export default function SchedulePage() {
  const { user, loading: sessionLoading } = useSession();
  const [view, setView] = useState<'week' | 'calendar'>('week');
  const showSidePanel =
    useSyncExternalStore(subscribeToScheduleWidth, hasTwoScheduleColumns, () => true) &&
    view === 'week';
  const [events, setEvents] = useState<EventRow[]>([]);
  const [weekEvents, setWeekEvents] = useState<WeekEvent[]>([]);
  const [eventTypes, setEventTypes] = useState<EventTypeRow[]>([]);
  const [gameTime, setGameTime] = useState<GamePhaseConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [decliningId, setDecliningId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createdMessage, setCreatedMessage] = useState('');
  const [weekCursor, setWeekCursor] = useState(() => getLocalWeekBounds(new Date()).start);
  const [monthCursor, setMonthCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [typeFilter, setTypeFilter] = useState('');
  const [modeFilter, setModeFilter] = useState('');
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const eventId = params.get('event');
    const startsAt = params.get('startsAt');
    if (!eventId || !startsAt) return;
    const date = new Date(startsAt);
    if (!Number.isFinite(date.getTime())) return;
    setWeekCursor(getLocalWeekBounds(date).start);
    setSelectedId(eventId);
  }, []);
  const generation = useRef(0);
  // Список недели листается по страницам (#389): события идут по времени, дни
  // внутри страницы сохраняют заголовки; смена недели или фильтра открывает
  // первую страницу. Навигация по неделям и месяцам — своя, над списком.
  const chronological = useMemo(
    () =>
      [...weekEvents].sort(
        (a, b) => +new Date(a.startsAt) - +new Date(b.startsAt) || a.id.localeCompare(b.id),
      ),
    [weekEvents],
  );
  const weekPage = useClientPage(chronological, {
    resetKey: `${weekCursor.toISOString()}|${typeFilter}|${modeFilter}`,
  });
  // Добровольный ивент создаёт любой активный участник (#354, план 2.1).
  const canCreate =
    !!user && (canCreateEvent(user, 'MANDATORY') || canCreateEvent(user, 'VOLUNTARY'));
  const load = useCallback(async () => {
    const request = ++generation.current;
    setPending(true);
    setError(null);
    const week = getLocalWeekBounds(weekCursor);
    const from =
      view === 'week'
        ? week.start
        : new Date(monthCursor.getFullYear(), monthCursor.getMonth(), -6);
    const to =
      view === 'week'
        ? week.end
        : new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 14);
    const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
    if (typeFilter) params.set('eventTypeId', typeFilter);
    if (modeFilter) params.set('mode', modeFilter);
    try {
      const [data, types, time] = await Promise.all([
        api<WeekEvent[] | EventRow[]>(
          `${view === 'week' ? '/schedule/week' : '/events'}?${params}`,
        ),
        api<EventTypeRow[]>('/event-types'),
        api<{ gameTimeAnchor: string; gameTimeDayMinutes: number; gameTimeNightMinutes: number }>(
          '/settings/game-time',
        ),
      ]);
      if (request !== generation.current) return;
      // Список недели скрывает завершённые; ждущие подведения итогов (#399)
      // остаются в нём со своим статусом, пока управляющий не подведёт итоги.
      const visibleWeekEvents =
        view === 'week' ? (data as WeekEvent[]).filter((event) => event.status !== 'FINISHED') : [];
      setEvents(view === 'week' ? visibleWeekEvents : data);
      setWeekEvents(visibleWeekEvents);
      setEventTypes(types);
      setGameTime({
        anchor: new Date(time.gameTimeAnchor),
        dayMinutes: time.gameTimeDayMinutes,
        nightMinutes: time.gameTimeNightMinutes,
      });
    } catch {
      if (request === generation.current) {
        setError('Не удалось загрузить расписание');
        setEvents([]);
        setWeekEvents([]);
      }
    } finally {
      if (request === generation.current) setPending(false);
    }
  }, [view, weekCursor, monthCursor, typeFilter, modeFilter]);
  useEffect(() => {
    if (!sessionLoading && (user?.memberId || user?.isAdmin)) void load();
    return () => {
      generation.current++;
    };
  }, [sessionLoading, user, load]);
  const selected = events.find((event) => event.id === selectedId);
  if (sessionLoading) return <Page>Загрузка…</Page>;
  if (!user)
    return (
      <Page>
        <PageHeader title="Расписание" subtitle="Раздел доступен членам гильдии после входа." />
      </Page>
    );
  if (!user.memberId && !user.isAdmin)
    return (
      <Page>
        <PageHeader
          title="Расписание"
          subtitle="Ваш аккаунт ещё не привязан к члену гильдии — отправьте заявку на привязку ника."
        />
      </Page>
    );
  const week = getLocalWeekBounds(weekCursor);
  const weekEventsByDay = groupEventsByLocalDay(weekPage.rows);
  const lastDay = new Date(week.end);
  lastDay.setDate(lastDay.getDate() - 1);
  const detail = selected ? (
    <EventCard
      key={selected.id}
      event={selected}
      gameTime={gameTime}
      presentation={showSidePanel ? 'panel' : 'dialog'}
      canManage={canManageEvent(user, selected)}
      canConduct={can(user, 'events.conduct', selected)}
      onClose={() => setSelectedId(null)}
      onChanged={load}
    />
  ) : null;
  return (
    <Page width="wide">
      <PageHeader title="Расписание ивентов" />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Вид расписания"
          className="flex gap-1 rounded-xl border border-line bg-surface-elevated p-1"
        >
          {(
            [
              { key: 'week', label: 'События' },
              { key: 'calendar', label: 'Календарь' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={view === tab.key}
              onClick={() => {
                setView(tab.key);
                setSelectedId(null);
              }}
              className={`min-h-11 rounded-lg px-4 py-2 text-sm md:min-h-0 font-semibold transition-all ${
                view === tab.key
                  ? 'bg-accent-soft text-accent shadow-sm'
                  : 'text-secondary hover:text-primary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {canCreate && (
          <Button variant="primary" onClick={() => setCreating(true)}>
            Создать ивент
          </Button>
        )}
      </div>
      {createdMessage && <p role="status">{createdMessage}</p>}
      {canCreate && creating && (
        <CreateEventDialog
          onClose={() => setCreating(false)}
          onCreated={(date, message) => {
            setCreating(false);
            setCreatedMessage(message);
            setTypeFilter('');
            setModeFilter('');
            setSelectedId(null);
            setWeekCursor(getLocalWeekBounds(date).start);
            setMonthCursor(new Date(date.getFullYear(), date.getMonth(), 1));
          }}
        />
      )}
      <Card className="mb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button
              aria-label={view === 'week' ? 'Предыдущая неделя' : 'Предыдущий месяц'}
              onClick={() => shift(-1)}
            >
              ←
            </Button>
            <span className="font-semibold">
              {view === 'week'
                ? `${week.start.toLocaleDateString('ru-RU')} — ${lastDay.toLocaleDateString('ru-RU')}`
                : monthCursor.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })}
            </span>
            <Button
              aria-label={view === 'week' ? 'Следующая неделя' : 'Следующий месяц'}
              onClick={() => shift(1)}
            >
              →
            </Button>
          </div>
          <div className="flex flex-wrap gap-3">
            <Field label="Тип:">
              <Select
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setSelectedId(null);
                }}
              >
                <option value="">все</option>
                {eventTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Режим:">
              <Select
                value={modeFilter}
                onChange={(e) => {
                  setModeFilter(e.target.value);
                  setSelectedId(null);
                }}
              >
                <option value="">все</option>
                {EVENT_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {MODE_LABELS[mode]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </div>
      </Card>
      {error && <ErrorText>{error}</ErrorText>}
      {pending && <p role="status">Загрузка расписания…</p>}
      {(!pending || (showSidePanel && !!selected)) &&
        !error &&
        (view === 'week' ? (
          <ScheduleColumns
            list={
              <Card id="schedule-week" focusAnchor>
                {weekEvents.length === 0 && <Muted>На этой неделе событий нет</Muted>}
                <div className="flex flex-col gap-4">
                  {Array.from(weekEventsByDay, ([day, dayEvents]) => (
                    <div key={day}>
                      <h2 className="mb-2 text-sm font-semibold text-secondary first-letter:uppercase">
                        {weekDayFormat.format(new Date(dayEvents[0].startsAt))}
                      </h2>
                      <ul className="flex flex-col gap-2">
                        {dayEvents.map((event) => (
                          <li key={event.id}>
                            <WeekEventButton
                              event={event}
                              selected={selectedId === event.id}
                              onSelect={() => setSelectedId(event.id)}
                              onDecline={() => setDecliningId(event.id)}
                            />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
                <Pagination
                  {...weekPage.pagination}
                  label="События недели"
                  hideOnSinglePage
                  anchorId="schedule-week"
                />
              </Card>
            }
            detail={
              showSidePanel &&
              (detail ?? (
                <div className="flex min-h-72 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-line-subtle bg-surface/60 p-8 text-center">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-10 w-10 text-text-muted"
                  >
                    <path d="M4 5h16v16H4zM4 9h16M8 3v4M16 3v4" />
                  </svg>
                  <p className="text-sm font-medium text-secondary">Выберите событие из списка</p>
                  <p className="max-w-56 text-xs text-text-muted">
                    Нажмите на событие слева, чтобы увидеть состав, фазы и управление
                  </p>
                </div>
              ))
            }
          />
        ) : (
          <Card>
            <Legend />
            <MonthGrid
              monthCursor={monthCursor}
              events={events}
              gameTime={gameTime}
              onSelect={(event) => setSelectedId(event.id)}
            />
          </Card>
        ))}
      {decliningId && (
        <DeclineEventDialog
          eventId={decliningId}
          onClose={() => setDecliningId(null)}
          onChanged={load}
        />
      )}
      {!showSidePanel && detail}
    </Page>
  );
  function shift(delta: number) {
    setSelectedId(null);
    if (view === 'week')
      setWeekCursor((prev) => {
        const next = new Date(prev);
        next.setDate(next.getDate() + delta * 7);
        return next;
      });
    else setMonthCursor((prev) => new Date(prev.getFullYear(), prev.getMonth() + delta, 1));
  }
}

/** Легенда раскраски фаз (план 2.1). */
function Legend() {
  return (
    <p className="mt-3 flex flex-wrap items-center gap-3 text-xs text-secondary">
      <span className="inline-flex items-center gap-1">
        <span className="inline-block h-3 w-5 rounded-sm bg-[#f5c84c]" /> день в игре
      </span>
      <span className="inline-flex items-center gap-1">
        <span className="inline-block h-3 w-5 rounded-sm bg-[#3b4a6b]" /> ночь в игре
      </span>
      <span>Полоска ивента разбита по фазам игрового цикла</span>
    </p>
  );
}

/** Сетка месяца: дни × строки-ивенты с полосками фаз день/ночь. */
function MonthGrid({
  monthCursor,
  events,
  gameTime,
  onSelect,
}: {
  monthCursor: Date;
  events: EventRow[];
  gameTime: GamePhaseConfig | null;
  onSelect: (event: EventRow) => void;
}) {
  const [expandedDay, setExpandedDay] = useState<string | null>(null);
  const days = useMemo(() => {
    const first = new Date(monthCursor.getFullYear(), monthCursor.getMonth(), 1);
    // Начинаем с понедельника
    const offset = (first.getDay() + 6) % 7;
    const start = new Date(first);
    start.setDate(first.getDate() - offset);
    return Array.from(
      { length: 42 },
      (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i),
    );
  }, [monthCursor]);

  return (
    <>
      <MobileCalendarList
        events={events}
        onSelect={onSelect}
        monthKey={monthCursor.toISOString()}
      />
      <div className="mt-3 hidden grid-cols-7 gap-1 text-sm sm:grid">
        {WEEKDAYS.map((day) => (
          <div key={day} className="pb-1 text-center text-xs font-semibold text-secondary">
            {day}
          </div>
        ))}
        {days.map((day) => {
          const dayEvents = events.filter(
            (event) => localDayKey(new Date(event.startsAt)) === localDayKey(day),
          );
          const inMonth = day.getMonth() === monthCursor.getMonth();
          const isToday = localDayKey(day) === localDayKey(new Date());
          return (
            <div
              key={day.toISOString()}
              className={`min-h-24 rounded-lg border p-1 ${
                inMonth ? 'border-line bg-surface' : 'border-line/40 bg-surface-muted/40'
              } ${isToday ? 'ring-1 ring-accent' : ''}`}
            >
              <div className={`text-right text-xs ${inMonth ? 'text-secondary' : 'text-disabled'}`}>
                {day.getDate()}
              </div>
              <div className="flex flex-col gap-0.5">
                {(expandedDay === localDayKey(day) ? dayEvents : dayEvents.slice(0, 4)).map(
                  (event) => (
                    <button
                      key={event.id}
                      type="button"
                      onClick={() => onSelect(event)}
                      className={`w-full text-left ${isPastEvent(event, new Date()) ? 'opacity-60' : ''}`}
                      title={`${event.name || event.eventTypeName} · ${new Date(event.startsAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })} · РЛ ${event.raidLeadName}`}
                    >
                      <EventPhaseBar event={event} gameTime={gameTime} />
                    </button>
                  ),
                )}
                {dayEvents.length > 4 && expandedDay !== localDayKey(day) && (
                  <button
                    type="button"
                    className="text-left text-xs text-accent"
                    onClick={() => setExpandedDay(localDayKey(day))}
                  >
                    +{dayEvents.length - 4}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * Полоска ивента, раскрашенная по фазам игрового времени (план 2.1):
 * ивент, накрывающий несколько фаз, сегментирован.
 */
function EventPhaseBar({ event, gameTime }: { event: EventRow; gameTime: GamePhaseConfig | null }) {
  const startsAt = new Date(event.startsAt);
  // Метка режима участия прямо в полоске (#354): у добровольного суффикс «· добровольный».
  const voluntarySuffix = event.participation === 'VOLUNTARY' ? ' · добровольный' : '';
  const label = `${startsAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })} ${event.name || event.eventTypeName}${voluntarySuffix}`;

  if (!gameTime) {
    return (
      <span className="block truncate rounded-sm bg-accent-soft px-1 text-[11px] leading-5 text-primary">
        {label}
      </span>
    );
  }

  const segments = splitIntoPhaseSegments(startsAt, new Date(event.endsAt), gameTime);
  const totalMs =
    startsAt.getTime() > 0 ? new Date(event.endsAt).getTime() - startsAt.getTime() : 1;

  return (
    <span
      className="relative flex h-5 w-full overflow-hidden rounded-sm border border-line"
      title={label}
    >
      <span className="absolute inset-0 z-10 truncate px-1 text-[11px] leading-5 text-white [text-shadow:0_1px_2px_#000]">
        {label}
      </span>
      {segments.map((segment, index) => (
        <span
          key={index}
          style={{
            width: `${Math.max(8, ((segment.endsAt.getTime() - segment.startsAt.getTime()) / totalMs) * 100)}%`,
          }}
          className={`block h-full ${segment.phase === 'DAY' ? 'bg-[#f5c84c]' : 'bg-[#3b4a6b]'}`}
        />
      ))}
    </span>
  );
}
