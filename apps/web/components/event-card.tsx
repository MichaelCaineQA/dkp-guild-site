'use client';
import { useSession } from './session-context';
import { EventParticipation } from './event-participation';
import { useEffect, useState, type FormEvent } from 'react';
import {
  can,
  isEventEditable,
  splitIntoPhaseSegments,
  EVENT_PARTICIPATION_LABELS,
  EVENT_STATUS_LABELS,
  type EventMode,
  type GamePhaseConfig,
} from '@dkp/shared';
import type { DashboardEvent as EventRow } from '@dkp/shared';
import { api } from '../lib/api';
import { CheckInPanel, RaidLeadCodePanel } from './checkin-panels';
import {
  FINISH_EVENT_COPY,
  FINISH_VOLUNTARY_COPY,
  START_EVENT_COPY,
  START_VOLUNTARY_COPY,
  finishStatus,
} from './event-actions';
import { AbsentMembersPanel } from './absent-members-panel';
import { EventRoster } from './event-roster';
import { EventSignups } from './event-signups';
import { EditEventRewardDialog } from './edit-event-reward-dialog';
import { EditEventScopeDialog } from './edit-event-scope-dialog';
import { EditRecurringEventDialog } from './edit-recurring-event-dialog';
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  ConfirmDialog,
  ErrorText,
  Field,
  Modal,
  Select,
} from './ui';
const MODE_LABELS: Record<EventMode, string> = { PVE: 'PvE', PVP: 'PvP' };
const STATUS_LABELS: Record<string, string> = EVENT_STATUS_LABELS;
/** Действие, которое меняет статус ивента; начало и окончание рейда открывают окно кода. */
type StatusAction = 'RUNNING' | 'FINALIZING' | 'FINISHED' | 'CANCELLED';
/** Карточка ивента: шкала фаз на его длительность, детали, статусы. */
export function EventCard({
  event,
  gameTime,
  canManage,
  canConduct,
  onClose,
  onChanged,
  presentation = 'dialog',
}: {
  presentation?: 'dialog' | 'panel';
  event: EventRow;
  gameTime: GamePhaseConfig | null;
  canManage: boolean;
  canConduct: boolean;
  onClose: () => void;
  onChanged: (changes?: Pick<EventRow, 'dkpReward'>) => void;
}) {
  const { user } = useSession();
  const canReassignRaidLead = !!user && can(user, 'events.manage');
  const [busy, setBusy] = useState(false);
  const [editingReward, setEditingReward] = useState(false);
  const [editingScope, setEditingScope] = useState(false);
  const [editingRecurring, setEditingRecurring] = useState(false);
  const [cancelScopeOpen, setCancelScopeOpen] = useState(false);
  const [editingRaidLead, setEditingRaidLead] = useState(false);
  const [members, setMembers] = useState<Array<{ id: string; nickname: string }> | null>(null);
  const [raidLeadId, setRaidLeadId] = useState(event.raidLeadId);
  const [raidLeadError, setRaidLeadError] = useState('');
  const [savingRaidLead, setSavingRaidLead] = useState(false);
  const [rosterVersion, setRosterVersion] = useState(0);
  /** Счётчик перезапуска блока кода: после «Начать»/«Завершить» код читается сразу. */
  const [codesVersion, setCodesVersion] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  /**
   * Статус, который эта карточка только что установила. Родитель перечитывает
   * ивент сам, но не везде обновляет открытую карточку (окно статистики держит
   * строку отчёта) — пока он не принёс новый статус, показываем свой.
   */
  const [statusOverride, setStatusOverride] = useState<{ from: string; to: string } | null>(null);
  /** Действие, ждущее подтверждения: окно кода открывается один раз, оконченный рейд не вернуть. */
  const [pending, setPending] = useState<'RUNNING' | 'FINALIZING' | 'FINISHED' | null>(null);
  const status =
    statusOverride && statusOverride.from === event.status ? statusOverride.to : event.status;
  // Добровольный ивент (#354): без чек-ина, отсутствий и проведения — набор участников.
  const voluntary = event.participation === 'VOLUNTARY';
  // Рейд окончен, итоги ждут управляющего (#399): кнопка статуса уже не нужна,
  // нужен переход к подведению итогов.
  const awaitingSummary = !voluntary && status === 'FINALIZING';
  const showConductActions = canConduct && isEventEditable(status);
  const showScopeAction = canManage && !voluntary && status === 'PLANNED';
  const showCancelAction = canManage && isEventEditable(status);
  const copy =
    pending === 'RUNNING'
      ? voluntary
        ? START_VOLUNTARY_COPY
        : START_EVENT_COPY
      : voluntary
        ? FINISH_VOLUNTARY_COPY
        : FINISH_EVENT_COPY;

  useEffect(() => {
    if (!editingRaidLead || members !== null) return;
    let active = true;
    api<Array<{ id: string; nickname: string }>>('/members')
      .then((result) => {
        if (active) setMembers(result);
      })
      .catch(() => {
        if (active) setRaidLeadError('Не удалось загрузить список участников');
      });
    return () => {
      active = false;
    };
  }, [editingRaidLead, members]);

  const saveRaidLead = async (e: FormEvent) => {
    e.preventDefault();
    if (savingRaidLead || !raidLeadId || raidLeadId === event.raidLeadId) return;
    setSavingRaidLead(true);
    setRaidLeadError('');
    try {
      await api(`/events/${event.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ raidLeadId }),
      });
      setEditingRaidLead(false);
      setMembers(null);
      onChanged();
    } catch {
      setRaidLeadError('Не удалось изменить рейд-лида. Проверьте права и статус ивента.');
    } finally {
      setSavingRaidLead(false);
    }
  };

  const changeStatus = async (action: StatusAction, cancelScope?: 'SERIES') => {
    setBusy(true);
    setMessage(null);
    try {
      await api(`/events/${event.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: action, ...(cancelScope ? { cancelScope } : {}) }),
      });
      setStatusOverride({ from: event.status, to: action });
      setPending(null);
      setMessage(
        action === 'RUNNING'
          ? voluntary
            ? 'Ивент начат'
            : 'Ивент начат — окно стартового кода открыто'
          : action === 'FINALIZING'
            ? 'Окно финального кода открыто. Проверьте отметки и подведите итоги.'
            : action === 'FINISHED'
              ? 'Ивент завершён'
              : 'Статус изменён',
      );
      // Код появляется в карточке сразу, не дожидаясь опроса.
      setCodesVersion((v) => v + 1);
      onChanged();
      if (action === 'CANCELLED') onClose();
    } catch (err) {
      const httpStatus = (err as { status?: number }).status;
      setPending(null);
      setMessage(
        httpStatus === 409
          ? 'Действие уже выполнено — статус ивента изменился'
          : 'Не удалось изменить статус',
      );
      // Ответ мог потеряться после выполнения: перечитываем статус сервера.
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const startsAt = new Date(event.startsAt);
  const endsAt = new Date(event.endsAt);
  const segments = gameTime ? splitIntoPhaseSegments(startsAt, endsAt, gameTime) : [];
  const totalMs = endsAt.getTime() - startsAt.getTime();

  const content = (
    <>
      <div
        className={`flex items-start justify-between gap-2 ${presentation === 'dialog' ? 'pr-8' : ''}`}
      >
        <div>
          <h2 className="text-xl font-semibold">
            {event.name || event.eventTypeName}{' '}
            <Badge tone="accent">{MODE_LABELS[event.mode]}</Badge>{' '}
            <Badge>{STATUS_LABELS[status]}</Badge>{' '}
            {voluntary && <Badge tone="success">{EVENT_PARTICIPATION_LABELS.VOLUNTARY}</Badge>}
          </h2>
          <p className="mt-1 text-sm text-secondary">
            {startsAt.toLocaleString('ru-RU', {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            — {endsAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}{' '}
          </p>
        </div>
        {presentation === 'panel' && (
          <button
            type="button"
            aria-label="Закрыть карточку"
            onClick={onClose}
            className="shrink-0 rounded-lg px-2.5 py-1 text-lg leading-none text-secondary transition-colors hover:bg-surface-hover hover:text-primary"
          >
            ×
          </button>
        )}
      </div>

      {segments.length > 0 && (
        <div className="mt-3">
          <p className="mb-1 text-xs text-secondary">
            Фазы игрового времени на длительность ивента:
          </p>
          <span className="flex h-6 w-full overflow-hidden rounded-md border border-line">
            {segments.map((segment, index) => (
              <span
                key={index}
                style={{
                  width: `${((segment.endsAt.getTime() - segment.startsAt.getTime()) / totalMs) * 100}%`,
                }}
                className={`flex items-center justify-center text-[10px] ${
                  segment.phase === 'DAY' ? 'bg-[#f5c84c] text-black' : 'bg-[#3b4a6b] text-white'
                }`}
              >
                {segment.phase === 'DAY' ? 'день' : 'ночь'}
              </span>
            ))}
          </span>
        </div>
      )}

      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <dt>Состав</dt>
        <dd>{event.scopeName}</dd>
        {!voluntary && (
          <>
            <dt className="text-secondary">Плата ДКП</dt>
            <dd>
              {event.dkpReward}{' '}
              {canManage && status === 'PLANNED' && (
                <Button
                  className="ml-1 px-2 py-1 text-xs"
                  aria-label="Изменить плату ДКП"
                  disabled={busy}
                  onClick={() => setEditingReward(true)}
                >
                  Изменить
                </Button>
              )}
            </dd>
          </>
        )}
        <dt className="text-secondary">Рейд-лид</dt>
        <dd>
          {event.raidLeadName}{' '}
          {canReassignRaidLead && (status === 'PLANNED' || status === 'RUNNING') && (
            <Button
              className="ml-1 px-2 py-1 text-xs"
              aria-label="Сменить рейд-лида"
              onClick={() => {
                setRaidLeadId(event.raidLeadId);
                setRaidLeadError('');
                setEditingRaidLead(true);
              }}
            >
              Изменить
            </Button>
          )}
        </dd>
        {event.place && (
          <>
            <dt className="text-secondary">Место сбора</dt>
            <dd>{event.place}</dd>
          </>
        )}
        {event.notes && (
          <>
            <dt className="text-secondary">Заметки</dt>
            <dd>{event.notes}</dd>
          </>
        )}
      </dl>

      {voluntary ? (
        <EventSignups
          key={`signups:${event.id}`}
          event={event}
          canManage={canManage}
          onChanged={onChanged}
        />
      ) : (
        <>
          {user?.memberId && (
            <EventParticipation
              key={event.id}
              eventId={event.id}
              onChanged={() => {
                setRosterVersion((v) => v + 1);
                onChanged();
              }}
            />
          )}

          {/* Чек-ин кодами (план 2.2): игрок отмечается, управляющий видит код.
              Финальное окно открыто и после окончания рейда — его открывает «Завершить ивент». */}
          {user?.memberId && status !== 'CANCELLED' && (
            <CheckInPanel key={`player-code-${codesVersion}`} eventId={event.id} />
          )}
          {canConduct && status !== 'CANCELLED' && (
            <RaidLeadCodePanel key={codesVersion} eventId={event.id} />
          )}

          {/* Оформленно отсутствующие (план 2.3): всем, авто-отметка при окончании рейда */}
          <AbsentMembersPanel
            key={`absences:${event.id}:${rosterVersion}`}
            eventId={event.id}
            eventStartsAt={event.startsAt}
            eventEndsAt={event.endsAt}
          />
          <EventRoster key={`roster:${event.id}:${rosterVersion}`} eventId={event.id} />
        </>
      )}

      {(showConductActions || awaitingSummary || showScopeAction || showCancelAction) && (
        <div className="mt-6 border-t border-line/60 pt-5">
          <div className="mx-auto flex max-w-md flex-wrap justify-center gap-3">
            {showConductActions && (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  setPending(status === 'PLANNED' ? 'RUNNING' : finishStatus(event.participation))
                }
              >
                {status === 'PLANNED' ? 'Начать ивент' : 'Завершить ивент'}
              </Button>
            )}
            {showConductActions && !voluntary && (
              <ButtonLink href={`/schedule/${event.id}/conduct`}>Страница проведения</ButtonLink>
            )}
            {/* Рейд окончен: осталось проверить отметки и подтвердить итоги (#399). */}
            {canConduct && awaitingSummary && (
              <ButtonLink variant="primary" href={`/schedule/${event.id}/conduct`}>
                Подвести итоги
              </ButtonLink>
            )}
            {showScopeAction && (
              <Button onClick={() => setEditingScope(true)}>Изменить состав</Button>
            )}
            {canManage && status === 'PLANNED' && event.seriesId && (
              <Button onClick={() => setEditingRecurring(true)}>Изменить ивент</Button>
            )}
            {showCancelAction && (
              <Button
                variant="danger"
                disabled={busy}
                onClick={() =>
                  event.seriesId ? setCancelScopeOpen(true) : void changeStatus('CANCELLED')
                }
              >
                Отменить
              </Button>
            )}
          </div>
        </div>
      )}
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
      {cancelScopeOpen && event.seriesId && (
        <Modal
          title="Отменить повторяющийся ивент"
          onClose={() => !busy && setCancelScopeOpen(false)}
        >
          <div className="space-y-4">
            <p>Отменить выбранный ивент или всю серию?</p>
            <div className="space-y-2">
              <Button disabled={busy} onClick={() => void changeStatus('CANCELLED')}>
                Этот ивент
              </Button>
              <p className="text-sm text-secondary">Отменить только выбранное событие.</p>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => void changeStatus('CANCELLED', 'SERIES')}
              >
                Всю серию
              </Button>
              <p className="text-sm text-secondary">
                Запланированные и идущие ивенты отменятся, будущие повторы прекратятся.
              </p>
            </div>
            <Button disabled={busy} onClick={() => setCancelScopeOpen(false)}>
              Назад
            </Button>
          </div>
        </Modal>
      )}
      {editingRecurring && event.seriesId && (
        <EditRecurringEventDialog
          event={event}
          canReassignRaidLead={canReassignRaidLead}
          onClose={() => setEditingRecurring(false)}
          onChanged={() => {
            onChanged();
            onClose();
          }}
        />
      )}
      {editingReward && canManage && status === 'PLANNED' && (
        <EditEventRewardDialog
          event={event}
          onClose={() => setEditingReward(false)}
          onChanged={(dkpReward) => onChanged({ dkpReward })}
        />
      )}
      {editingScope && (
        <EditEventScopeDialog
          event={event}
          onClose={() => setEditingScope(false)}
          onChanged={() => {
            onChanged();
            onClose();
          }}
        />
      )}
      {editingRaidLead && (
        <Modal title="Изменить рейд-лида" onClose={() => setEditingRaidLead(false)}>
          <form onSubmit={saveRaidLead}>
            <div className="space-y-4">
              <Field label="Рейд-лид:">
                <Select
                  aria-label="Рейд-лид"
                  value={raidLeadId}
                  onChange={(e) => setRaidLeadId(e.target.value)}
                  disabled={!members || savingRaidLead}
                >
                  <option value="">Выберите участника</option>
                  {members?.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.nickname}
                    </option>
                  ))}
                </Select>
              </Field>
              {raidLeadError && (
                <div role="alert">
                  <ErrorText>{raidLeadError}</ErrorText>
                </div>
              )}
              <Button
                type="submit"
                variant="primary"
                disabled={
                  !members || savingRaidLead || !raidLeadId || raidLeadId === event.raidLeadId
                }
              >
                Сохранить рейд-лида
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {!canConduct && !canManage && (
        <p className="mt-3 text-xs text-secondary">
          Проведение ивента доступно Главе, Админу, Офицеру и назначенному РЛ.
        </p>
      )}
      {message && <p className="mt-2 text-sm">{message}</p>}
    </>
  );
  return presentation === 'panel' ? (
    <Card>{content}</Card>
  ) : (
    <Modal title={event.name || event.eventTypeName} onClose={onClose} wide heading={false}>
      {content}
    </Modal>
  );
}
