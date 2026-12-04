'use client';

import { useEffect, useMemo, useState } from 'react';
import { can, absenceSeenActorKey } from '@dkp/shared';
import { useSession } from '../../components/session-context';
import { api } from '../../lib/api';
import { pageParams, usePagedQuery, type PagedResult } from '../../lib/pagination';
import {
  Badge,
  Button,
  Card,
  ErrorText,
  Field,
  Input,
  LoadError,
  Muted,
  Notice,
  Page,
  PageHeader,
  Pagination,
  SectionTitle,
  Select,
  Table,
} from '../../components/ui';

interface AbsenceRow {
  eventName?: string | null;
  id: string;
  memberId: string;
  memberName: string;
  dateFrom: string;
  dateTo: string;
  allDay?: boolean;
  reason: string;
  status: string;
  seenBy: string[];
}

type MemberOption = { id: string; nickname: string };

/**
 * «Мои отсутствия» (issue #11, план 2.3): подать заявку (период + причина),
 * отменить до начала; офицерам — список всех заявок с отметкой «Увидел».
 * Видимость причины ограничена; апрува нет — заявка сразу уважительная.
 */
export default function AbsencesPage() {
  const { user, loading: sessionLoading } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<MemberOption[]>([]);

  const canSee = useMemo(
    () =>
      !!user &&
      can({ rank: user.rank, isAdmin: user.isAdmin, memberId: user.memberId }, 'absence.see'),
    [user],
  );
  const hasMember = !!user?.memberId;

  // Оба списка листаются на сервере (#389). Какой диапазон видимости применять
  // (свои заявки, группа руководителя, вся гильдия), решает сервер — до разбиения
  // на страницы.
  const mine = usePagedQuery<AbsenceRow>({
    url: (page) => (hasMember ? `/absences/mine?${pageParams(page)}` : null),
  });
  const all = usePagedQuery<AbsenceRow>({
    url: (page) => (hasMember || canSee ? `/absences?${pageParams(page)}` : null),
  });

  useEffect(() => {
    if (sessionLoading || !hasMember) return;
    let active = true;
    api<MemberOption[]>('/absences/candidates')
      .then((rows) => {
        if (active) setCandidates(rows);
      })
      .catch(() => {
        if (active) setError('Не удалось загрузить игроков для заявки');
      });
    return () => {
      active = false;
    };
  }, [sessionLoading, hasMember]);

  /** Действие с заявкой меняет оба списка — перечитываются показанные страницы. */
  const reload = () => {
    mine.reload();
    all.reload();
  };

  if (sessionLoading) {
    return <Page>Загрузка…</Page>;
  }

  if (!user) {
    return (
      <Page>
        <PageHeader title="Отсутствия" subtitle="Раздел доступен членам гильдии после входа." />
      </Page>
    );
  }

  if (!user.memberId && !user.isAdmin) {
    return (
      <Page>
        <PageHeader
          title="Отсутствия"
          subtitle="Ваш аккаунт ещё не привязан к члену гильдии — отправьте заявку на привязку ника."
        />
      </Page>
    );
  }

  const allTitle = canSee ? 'Все заявки гильдии' : 'Заявки моей группы';

  return (
    <Page>
      <PageHeader
        title="Мои отсутствия"
        subtitle="Заявка без апрува сразу означает уважительную причину. Подать можно не позже чем за 3 минуты до старта ивента."
      />
      {error && <ErrorText>{error}</ErrorText>}
      {message && <Notice tone="success">{message}</Notice>}
      {user.memberId && (
        <AbsenceForm
          busy={busy}
          candidates={candidates}
          onSubmit={async (body) => {
            setBusy(true);
            setMessage(null);
            try {
              await api('/absences', { method: 'POST', body: JSON.stringify(body) });
              setMessage('Заявка подана');
              setError(null);
              reload();
            } catch (err) {
              const status = (err as { status?: number }).status;
              setMessage(null);
              setError(
                status === 409
                  ? 'Нельзя подать заявку на полностью прошедший период'
                  : status === 400
                    ? 'Проверьте даты и причину (от 3 символов)'
                    : 'Не удалось подать заявку',
              );
            } finally {
              setBusy(false);
            }
          }}
        />
      )}

      <div className="mt-4" />
      <Card id="absences-mine" focusAnchor>
        <SectionTitle>Мои заявки</SectionTitle>
        <AbsenceList
          list={mine}
          label="Мои заявки"
          anchorId="absences-mine"
          emptyText="Заявок пока нет"
          mine
          busy={busy}
          onCancel={async (id) => {
            setBusy(true);
            setError(null);
            try {
              await api(`/absences/${id}`, { method: 'DELETE' });
              setMessage('Заявка отменена');
              reload();
            } catch (err) {
              const status = (err as { status?: number }).status;
              setError(
                status === 409 ? 'Ивент уже начался — отменить нельзя' : 'Не удалось отменить',
              );
            } finally {
              setBusy(false);
            }
          }}
        />
      </Card>

      {/* Руководству общий список виден всегда; рядовому — только когда в его
          группе есть заявки, которые он подаёт или должен учесть. */}
      {canSee || all.error || all.total > 0 ? (
        <>
          <div className="mt-4" />
          <Card id="absences-all" focusAnchor>
            <SectionTitle>{allTitle}</SectionTitle>
            <AbsenceList
              list={all}
              label={allTitle}
              anchorId="absences-all"
              emptyText="Активных заявок нет"
              busy={busy}
              myMemberId={absenceSeenActorKey(user)}
              onSeen={async (id) => {
                try {
                  await api(`/absences/${id}/seen`, { method: 'POST' });
                  reload();
                } catch {
                  setError('Не удалось отметить «Увидел»');
                }
              }}
            />
          </Card>
        </>
      ) : null}
    </Page>
  );
}

/** Форма подачи: день или период (с–по) + причина (план 2.3). */
function AbsenceForm({
  busy,
  candidates,
  onSubmit,
}: {
  busy: boolean;
  candidates: MemberOption[];
  onSubmit: (body: {
    memberId?: string;
    dateFrom: string;
    dateTo: string;
    reason: string;
    allDay: boolean;
  }) => Promise<void>;
}) {
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [mode, setMode] = useState<'day' | 'interval'>('day');
  const [timeFrom, setTimeFrom] = useState('');
  const [timeTo, setTimeTo] = useState('');
  const [reason, setReason] = useState('');
  const [periodError, setPeriodError] = useState('');
  const [memberId, setMemberId] = useState('');

  return (
    <Card>
      <SectionTitle>Подать заявку</SectionTitle>
      <Muted>
        События, до начала которых осталось меньше установленного срока, не попадут в заявку.
      </Muted>
      <Field label="Режим">
        <Select value={mode} onChange={(e) => setMode(e.target.value as 'day' | 'interval')}>
          <option value="day">Весь день</option>
          <option value="interval">Промежуток времени</option>
        </Select>
      </Field>
      <form
        className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          const start = new Date(`${dateFrom}T${mode === 'day' ? '00:00' : timeFrom}`);
          const end = new Date(`${dateTo || dateFrom}T${mode === 'day' ? '00:00' : timeTo}`);
          if (mode === 'day') end.setDate(end.getDate() + 1);
          if (!Number.isFinite(+start) || !Number.isFinite(+end) || end <= start) {
            setPeriodError('Окончание должно быть позже начала');
            return;
          }
          setPeriodError('');
          void onSubmit({
            ...(memberId ? { memberId } : {}),
            dateFrom: start.toISOString(),
            dateTo: end.toISOString(),
            allDay: mode === 'day',
            reason,
          });
        }}
      >
        {candidates.length > 0 && (
          <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="text-secondary">Игрок</span>
            <Select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
              <option value="">Я</option>
              {candidates.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.nickname}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-secondary">С</span>
          <Input
            type="date"
            value={dateFrom}
            required
            onChange={(e) => setDateFrom(e.target.value)}
          />
        </label>
        {mode === 'interval' && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-secondary">Время начала</span>
            <Input
              type="time"
              required
              value={timeFrom}
              onChange={(e) => setTimeFrom(e.target.value)}
            />
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-secondary">По (необязательно)</span>
          <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
        </label>
        {mode === 'interval' && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-secondary">Время окончания</span>
            <Input
              type="time"
              required
              value={timeTo}
              onChange={(e) => setTimeTo(e.target.value)}
            />
          </label>
        )}
        <div className="flex min-w-0 flex-col gap-2 sm:flex-1 sm:basis-72 sm:flex-row sm:items-end">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            <span className="text-secondary">Причина (видна вам и руководству)</span>
            <Input
              value={reason}
              required
              minLength={3}
              maxLength={500}
              placeholder="Например: работа, отпуск"
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <Button variant="primary" type="submit" disabled={busy || !dateFrom || reason.length < 3}>
            Подать
          </Button>
        </div>
      </form>
      {periodError && <ErrorText>{periodError}</ErrorText>}
    </Card>
  );
}

/** Одна страница заявок: загрузка, ошибка с повтором, таблица и навигация. */
function AbsenceList({
  list,
  label,
  anchorId,
  emptyText,
  mine = false,
  onCancel,
  onSeen,
  busy,
  myMemberId,
}: {
  list: PagedResult<AbsenceRow>;
  /** Название списка для навигации по страницам. */
  label: string;
  anchorId: string;
  emptyText: string;
  mine?: boolean;
  onCancel?: (id: string) => Promise<void>;
  onSeen?: (id: string) => Promise<void>;
  busy?: boolean;
  myMemberId?: string | null;
}) {
  return (
    <>
      {list.error && <LoadError message="Не удалось загрузить заявки" onRetry={list.reload} />}
      {list.loading ? (
        <p role="status">Загрузка…</p>
      ) : list.error ? null : list.entries.length === 0 ? (
        <Muted>{emptyText}</Muted>
      ) : (
        <>
          <AbsenceTable
            rows={list.entries}
            mine={mine}
            onCancel={onCancel}
            onSeen={onSeen}
            busy={busy}
            myMemberId={myMemberId}
          />
          <Pagination {...list.pagination} label={label} hideOnSinglePage anchorId={anchorId} />
        </>
      )}
    </>
  );
}

/** Таблица заявок: свои — с отменой, офицерские — с «Увидел». */
function AbsenceTable({
  rows,
  mine = false,
  onCancel,
  onSeen,
  busy,
  myMemberId,
}: {
  rows: AbsenceRow[];
  mine?: boolean;
  onCancel?: (id: string) => Promise<void>;
  onSeen?: (id: string) => Promise<void>;
  busy?: boolean;
  myMemberId?: string | null;
}) {
  return (
    <Table>
      <thead>
        <tr>
          <Table.Th>Кто</Table.Th>
          <Table.Th>Период</Table.Th>
          <Table.Th>Причина</Table.Th>
          <Table.Th>Увидели</Table.Th>
          <Table.Th>Действия</Table.Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <Table.Td>
              {row.memberName}
              {myMemberId && row.memberId === myMemberId && <Muted> (вы)</Muted>}
            </Table.Td>
            <Table.Td>
              {row.eventName && <span className="block font-medium">{row.eventName}</span>}
              {row.allDay
                ? `${new Date(row.dateFrom).toLocaleDateString('ru-RU')} — ${new Date(new Date(row.dateTo).getTime() - 1).toLocaleDateString('ru-RU')} (весь день)`
                : `${new Date(row.dateFrom).toLocaleString('ru-RU')} — ${new Date(row.dateTo).toLocaleString('ru-RU')}`}
            </Table.Td>
            <Table.Td className="break-words">{row.reason || 'Без причины'}</Table.Td>
            <Table.Td>
              {row.seenBy.length > 0 ? (
                <Badge tone="success">{row.seenBy.length} видели</Badge>
              ) : (
                <Muted>—</Muted>
              )}
            </Table.Td>
            <Table.Td>
              {mine && onCancel && (
                <Button disabled={busy} onClick={() => void onCancel(row.id)}>
                  Отменить
                </Button>
              )}
              {!mine && onSeen && (
                <Button
                  disabled={busy || row.seenBy.includes(myMemberId ?? '')}
                  onClick={() => void onSeen(row.id)}
                >
                  {row.seenBy.includes(myMemberId ?? '') ? '✓ Увидено' : 'Увидел'}
                </Button>
              )}
            </Table.Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
