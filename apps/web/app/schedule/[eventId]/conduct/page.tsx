'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  applyEventSummarySchema,
  can,
  canDecideLotOutcome,
  EVENT_STATUS_LABELS,
  type ApplyEventSummaryInput,
  type ApplyEventSummaryResult,
  type EventSummaryRow,
  type SummaryAction,
} from '@dkp/shared';
import { useSession } from '../../../../components/session-context';
import { createRequestId } from '../../../../lib/request-id';
import { api } from '../../../../lib/api';
import { useClientPage } from '../../../../lib/pagination';
import { AbsentMembersPanel } from '../../../../components/absent-members-panel';
import { CheckInPanel, RaidLeadCodePanel } from '../../../../components/checkin-panels';
import { FINISH_EVENT_COPY, START_EVENT_COPY } from '../../../../components/event-actions';
import { LootPanel } from '../../../../components/loot-panel';
import { SummaryCorrectionDialog } from '../../../../components/summary-correction-dialog';
import {
  Button,
  Card,
  ConfirmDialog,
  ErrorText,
  EventSummaryTable,
  describeSummaryAction,
  Muted,
  Notice,
  Page,
  PageHeader,
  Pagination,
  SectionTitle,
  Stack,
} from '../../../../components/ui';
interface EventRow {
  id: string;
  name?: string;
  eventTypeName: string;
  status: string;
  startsAt: string;
  endsAt: string;
  dkpReward: number;
  raidLeadId: string;
  creatorId?: string | null;
  raidLeadName: string;
  participation?: 'MANDATORY' | 'VOLUNTARY';
}
const STATUS_LABELS: Record<string, string> = EVENT_STATUS_LABELS;
export default function ConductPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user, loading } = useSession();
  const [event, setEvent] = useState<EventRow | null>(null);
  const [rows, setRows] = useState<EventSummaryRow[]>([]);
  const [error, setError] = useState('');
  const [failure, setFailure] = useState('');
  const [message, setMessage] = useState('');
  /** Ошибка «Начать»/«Завершить» — в странице: панель перечитывается вместе со статусом ивента. */
  const [statusError, setStatusError] = useState('');
  const [version, setVersion] = useState(0);
  const [actions, setActions] = useState<SummaryAction[]>([]);
  const [editing, setEditing] = useState<{
    row: EventSummaryRow;
    kind: SummaryAction['kind'];
  } | null>(null);
  const [attempt, setAttempt] = useState<ApplyEventSummaryInput | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const load = useCallback(async () => {
    try {
      const value = await api<EventRow>(`/events/${eventId}`);
      // Добровольный ивент (#354, план 2.2): проведения нет, чек-лист не запрашиваем.
      const checklist =
        value.participation === 'VOLUNTARY'
          ? []
          : await api<EventSummaryRow[]>(`/events/${eventId}/conduct/checklist`);
      setEvent(value);
      setRows(checklist);
      setError('');
      setVersion((v) => v + 1);
    } catch {
      setError('Не удалось загрузить ивент');
    }
  }, [eventId]);
  useEffect(() => {
    if (!loading && (user?.memberId || user?.isAdmin)) void load();
  }, [loading, user, load]);
  // Чек-лист и подготовленные корректировки листаются по страницам (#389).
  // Черновик корректировок хранится в состоянии страницы: смена страницы
  // таблицы и перечитывание списка его не трогают, а строка корректировки
  // ищется по memberId — не по позиции в таблице.
  const checklist = useClientPage(rows);
  const corrections = useClientPage(actions);
  if (loading) return <Page>Загрузка…</Page>;
  if (!user || (!user.memberId && !user.isAdmin))
    return (
      <Page>
        <PageHeader
          title="Проведение ивента"
          subtitle="Раздел доступен членам гильдии после входа."
        />
      </Page>
    );
  if (!event) return <Page>{error ? <ErrorText>{error}</ErrorText> : 'Загрузка…'}</Page>;
  if (event.participation === 'VOLUNTARY')
    return (
      <Page>
        <PageHeader
          title={`Проведение: ${event.name || event.eventTypeName}`}
          subtitle="У добровольного ивента нет проведения: состав ведётся открытой записью в карточке ивента."
        />
      </Page>
    );
  const allowed = can(user, 'events.conduct', event);
  const canEdit = allowed && event.status !== 'CANCELLED';
  const locked = busy || attempt !== null;
  // Рейд окончен, итоги ждут управляющего (#399): «Подвести итоги» завершает
  // ивент — с корректировками или без них. В прочих статусах кнопка применяет
  // только подготовленные корректировки.
  const awaitingSummary = event.status === 'FINALIZING';
  const canApply = allowed && (actions.length > 0 || awaitingSummary || attempt !== null);
  const apply = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailure('');
    setMessage('');
    try {
      const submission = attempt ?? { requestId: createRequestId(), actions };
      setAttempt(submission);
      const result = await api<ApplyEventSummaryResult>(`/events/${eventId}/conduct/summary`, {
        method: 'POST',
        body: JSON.stringify(submission),
      });
      setActions([]);
      setAttempt(null);
      setMessage(
        result.finished
          ? `Итоги подведены — ивент завершён. Корректировок: ${result.applied}.`
          : `Итоги сохранены. Корректировок: ${result.applied}${result.repeated ? ' (повтор запроса без новых начислений)' : ''}.`,
      );
      window.dispatchEvent(new Event('dkp:changed'));
      await load();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (!attempt && status && [400, 403, 404, 409].includes(status)) {
        setAttempt(null);
        setFailure(
          status === 409
            ? 'Запрос отклонён: данные изменились или ивент отменён. Проверьте черновик по обновлённому списку.'
            : 'Запрос отклонён. Проверьте права, состав и поля корректировок.',
        );
        await load();
      } else
        setFailure(
          'Результат не подтверждён. Черновик зафиксирован: повторите тот же запрос. Повтор не начислит ДКП дважды.',
        );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const stats = (status: string) => rows.filter((r) => r.attendanceStatus === status).length;
  return (
    <Page width="wide">
      <PageHeader
        title={`Проведение: ${event.name || event.eventTypeName}`}
        subtitle={`${new Date(event.startsAt).toLocaleString('ru-RU')} · РЛ: ${event.raidLeadName} · плата ${event.dkpReward} ДКП · ${STATUS_LABELS[event.status]}`}
      />
      <Stack>
        {error && <ErrorText>{error}</ErrorText>}
        {message && <Notice tone="success">{message}</Notice>}
        <AbsentMembersPanel
          key={version}
          eventId={event.id}
          eventStartsAt={event.startsAt}
          eventEndsAt={event.endsAt}
        />
        {/* Код виден управляющему при любом статусе, кроме отмены: финальное окно
            открывается тем же нажатием, что оканчивает рейд, и действует ещё windowSec. */}
        {allowed && event.status !== 'CANCELLED' && (
          <ConductActionsPanel
            key={`codes-${version}`}
            eventId={eventId}
            status={event.status}
            showOwnCheckIn={Boolean(user.memberId)}
            error={statusError}
            onDone={(msg) => {
              setStatusError('');
              setMessage(msg);
              void load();
            }}
            onError={(msg) => {
              setStatusError(msg);
              void load();
            }}
          />
        )}
        <LootPanel
          key={`loot-${version}`}
          eventId={eventId}
          canEdit={allowed && (event.status === 'PLANNED' || event.status === 'RUNNING')}
          // Лоты живут своими таймерами при любом статусе ивента (план 2.4):
          // управляющий ивента продлевает; Глава/Админ начинает заново, отменяет
          // и решает исход (#386).
          canManage={allowed}
          canDecide={canDecideLotOutcome(user)}
        />
        <Card id="conduct-checklist" focusAnchor>
          <SectionTitle>Чек-лист участников</SectionTitle>
          <p className="mb-2 text-sm text-secondary">
            Присутствие: {stats('PRESENT')} участвовали · {stats('LATE')} опоздали ·{' '}
            {stats('EXCUSED_ABSENCE')} по ув. причине · всего начислено{' '}
            {rows.reduce((sum, row) => sum + row.dkpEarned, 0)} ДКП
          </p>
          <p className="mb-3 text-xs text-secondary">
            Автостатус рассчитан по текущим кодам и отсутствиям; пока окна не закрыты, он может
            измениться. Ранее сохранённая ручная отметка имеет приоритет.
          </p>
          <Button disabled={busy} onClick={() => void load()}>
            Обновить список
          </Button>
          <EventSummaryTable
            rows={checklist.rows}
            actions={actions}
            canEdit={canEdit}
            locked={locked}
            onEdit={(row, kind) => setEditing({ row, kind })}
          />
          <Pagination
            {...checklist.pagination}
            label="Чек-лист участников"
            hideOnSinglePage
            anchorId="conduct-checklist"
          />
        </Card>
        {(canEdit || attempt) && (
          <Card id="conduct-corrections" focusAnchor>
            <SectionTitle>Подготовленные корректировки ({actions.length})</SectionTitle>
            <Muted>
              ДКП за код рассчитываются по настройкам гильдии. Записи журнала не переписываются.
              Черновик сохраняется только при применении итогов.
            </Muted>
            {actions.length === 0 && (
              <p className="mt-2">
                {awaitingSummary
                  ? 'Корректировок нет — итоги будут подтверждены как есть, ивент станет «Завершён».'
                  : 'Корректировок пока нет'}
              </p>
            )}
            <ol className="my-3 flex flex-col gap-2">
              {corrections.rows.map((action, position) => {
                // номер и позиция в черновике — от начала списка, а не страницы
                const index = corrections.offset + position;
                return (
                  <li
                    key={index}
                    className="flex flex-wrap items-center justify-between gap-2 text-sm"
                  >
                    <span>
                      {rows.find((row) => row.memberId === action.memberId)?.memberName ??
                        'Участник'}
                      : {describeSummaryAction(action)}
                    </span>
                    <Button
                      disabled={locked}
                      aria-label={`Убрать корректировку ${index + 1}`}
                      onClick={() => setActions((prev) => prev.filter((_, i) => i !== index))}
                    >
                      Убрать
                    </Button>
                  </li>
                );
              })}
            </ol>
            <Pagination
              {...corrections.pagination}
              label="Подготовленные корректировки"
              hideOnSinglePage
              anchorId="conduct-corrections"
            />
            {failure && (
              <div role="alert">
                <ErrorText>{failure}</ErrorText>
              </div>
            )}
            {allowed && (
              <Button variant="primary" disabled={busy || !canApply} onClick={() => void apply()}>
                {busy ? 'Сохранение…' : attempt ? 'Повторить применение' : 'Подвести итоги'}
              </Button>
            )}
          </Card>
        )}
        {!canEdit && (
          <Muted>
            {event.status === 'CANCELLED'
              ? 'Ивент отменён — только просмотр.'
              : 'Корректировки доступны Главе, Админу и назначенному РЛ.'}
          </Muted>
        )}
        {canEdit && !locked && editing && (
          <SummaryCorrectionDialog
            row={editing.row}
            kind={editing.kind}
            onClose={() => setEditing(null)}
            onAdd={(action) => {
              const next = [...actions, action];
              if (
                !applyEventSummarySchema.safeParse({
                  requestId: '00000000-0000-4000-8000-000000000000',
                  actions: next,
                }).success
              )
                return 'Такая корректировка уже подготовлена либо пакет слишком велик.';
              setActions(next);
              setFailure('');
              return null;
            }}
          />
        )}
      </Stack>
    </Page>
  );
}
/**
 * Кнопки «Начать ивент» и «Завершить ивент» и код чек-ина (план 2.2): окно
 * кода открывается в момент нажатия — раньше или позже планового времени.
 */
function ConductActionsPanel({
  eventId,
  status,
  showOwnCheckIn,
  error,
  onDone,
  onError,
}: {
  eventId: string;
  status: string;
  showOwnCheckIn: boolean;
  error: string;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  /** Действие, ждущее подтверждения: окно кода открывается один раз, оконченный рейд не вернуть. */
  const [pending, setPending] = useState<'RUNNING' | 'FINALIZING' | null>(null);
  const copy = pending === 'RUNNING' ? START_EVENT_COPY : FINISH_EVENT_COPY;
  const changeStatus = async (action: 'RUNNING' | 'FINALIZING') => {
    setBusy(true);
    try {
      await api(`/events/${eventId}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: action }),
      });
      setPending(null);
      onDone(
        action === 'RUNNING'
          ? 'Ивент начат — окно стартового кода открыто'
          : 'Окно финального кода открыто. Проверьте отметки и подведите итоги.',
      );
    } catch (err) {
      const httpStatus = (err as { status?: number }).status;
      setPending(null);
      // Статус перечитывается и при сбое: ответ мог потеряться после выполнения.
      onError(
        httpStatus === 409
          ? 'Действие уже выполнено — статус ивента изменился.'
          : 'Не удалось выполнить действие. Проверьте соединение и статус ивента.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <SectionTitle>Управление ивентом</SectionTitle>
      {status === 'PLANNED' && (
        <>
          <p className="mb-3 text-sm text-secondary">
            Начните ивент, когда рейд соберётся: окно стартового кода откроется в момент нажатия.
          </p>
          <Button variant="primary" disabled={busy} onClick={() => setPending('RUNNING')}>
            Начать ивент
          </Button>
        </>
      )}
      {status === 'RUNNING' && (
        <>
          <p className="mb-3 text-sm text-secondary">
            Завершите ивент, когда рейд закончится: окно финального кода откроется в момент нажатия.
            Дроп и лоты фиксируются до окончания рейда.
          </p>
          <Button variant="primary" disabled={busy} onClick={() => setPending('FINALIZING')}>
            Завершить ивент
          </Button>
        </>
      )}
      {status === 'FINALIZING' && (
        <p className="text-sm text-secondary">
          Рейд окончен — участники отмечаются финальным кодом, пока окно открыто. Проверьте чек-лист
          и подведите итоги: с корректировками или без них. Ивент станет «Завершён» только после
          этого.
        </p>
      )}
      <RaidLeadCodePanel eventId={eventId} />
      {showOwnCheckIn && <CheckInPanel eventId={eventId} />}
      {error && <ErrorText>{error}</ErrorText>}
      {pending && (
        <ConfirmDialog
          title={copy.title}
          confirmLabel={copy.confirmLabel}
          busy={busy}
          onConfirm={() => void changeStatus(pending)}
          onCancel={() => setPending(null)}
        >
          <p>{copy.text}</p>
        </ConfirmDialog>
      )}
    </Card>
  );
}
