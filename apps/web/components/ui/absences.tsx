import type { PageControl } from '../../lib/pagination';
import { Button } from './controls';
import { ErrorText, Muted } from './layout';
import { Pagination } from './pagination';
export interface EventAbsenceRow {
  id: string;
  memberId: string;
  memberName: string;
  reason: string | null;
  canMarkSeen: boolean;
  seenBy: string[];
}
export function EventAbsences({
  rows,
  count,
  actorKey,
  canSee,
  busyId,
  error,
  onSeen,
  pagination,
}: {
  /** Строки показанной страницы. */
  rows: EventAbsenceRow[];
  /** Отсутствующих игроков во всём списке — заголовок не зависит от страницы. */
  count?: number;
  actorKey: string | null;
  canSee: boolean;
  busyId: string | null;
  error: string;
  onSeen: (id: string) => void;
  /** Навигация по страницам, когда отсутствующих больше страницы (#389). */
  pagination?: PageControl;
}) {
  return (
    <section
      className="mt-3 scroll-mt-24 rounded-lg border border-warning/40 bg-warning-soft p-3"
      id="event-absences"
      tabIndex={pagination ? -1 : undefined}
    >
      <p className="text-xs font-semibold text-warning">
        Отсутствуют по уважительной ({count ?? new Set(rows.map((r) => r.memberId)).size}) — не
        отмечаются вручную:
      </p>
      {error && (
        <div role="alert">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      <ul className="mt-2 flex flex-col gap-3">
        {rows.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <div>
              <span className="font-medium">{row.memberName}</span>
              <span className="text-secondary">
                {' '}
                — {row.reason === null ? 'Причина скрыта' : row.reason || 'Без причины'}
              </span>
              {row.seenBy.length > 0 && <Muted> · Просмотрели: {row.seenBy.length}</Muted>}
            </div>
            {(canSee || row.canMarkSeen) && actorKey && (
              <Button
                disabled={busyId !== null || row.seenBy.includes(actorKey)}
                onClick={() => onSeen(row.id)}
              >
                {row.seenBy.includes(actorKey)
                  ? '✓ Увидено'
                  : busyId === row.id
                    ? 'Сохранение…'
                    : 'Увидел'}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {pagination && (
        <Pagination
          {...pagination}
          label="Отсутствующие"
          hideOnSinglePage
          anchorId="event-absences"
        />
      )}
    </section>
  );
}
