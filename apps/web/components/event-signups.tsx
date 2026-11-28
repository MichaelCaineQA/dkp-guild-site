'use client';

import { useCallback, useEffect, useState } from 'react';
import type { DashboardEvent, EventSignupState } from '@dkp/shared';
import { api } from '../lib/api';
import { useSession } from './session-context';
import { Badge, Button, ErrorText, Field, Muted, SectionTitle, Select } from './ui';

type EventDetail = DashboardEvent & { signups: EventSignupState | null };

function serverMessage(error: unknown, fallback: string): string {
  const body = (error as { body?: { message?: string } }).body;
  return typeof body?.message === 'string' ? body.message : fallback;
}

/**
 * Карточка набора добровольного ивента (#353, #354): состав записавшихся,
 * занятые места и состояние записи. Игрок записывается и выходит сам;
 * организатор и офицеры открывают/закрывают набор и меняют состав вручную.
 * После завершения или отмены ивента состав доступен только для чтения.
 */
export function EventSignups({
  event,
  canManage,
  onChanged,
}: {
  event: DashboardEvent;
  canManage: boolean;
  onChanged: () => void;
}) {
  const { user } = useSession();
  const [detail, setDetail] = useState<EventDetail | null>(null);
  const [error, setError] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [members, setMembers] = useState<Array<{ id: string; nickname: string }> | null>(null);
  const [adding, setAdding] = useState(false);
  const [memberId, setMemberId] = useState('');

  const load = useCallback(async () => {
    try {
      setDetail(await api<EventDetail>(`/events/${event.id}`));
      setError('');
    } catch {
      setError('Не удалось загрузить состав набора');
    }
  }, [event.id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Список участников для ручного добавления грузится только организатору.
  useEffect(() => {
    if (!canManage || members !== null) return;
    let active = true;
    api<Array<{ id: string; nickname: string }>>('/members')
      .then((rows) => {
        if (active) setMembers(rows);
      })
      .catch(() => {
        if (active) setFailure('Не удалось загрузить список участников');
      });
    return () => {
      active = false;
    };
  }, [canManage, members]);

  async function run(action: () => Promise<unknown>, fallback: string) {
    if (busy) return;
    setBusy(true);
    setFailure('');
    try {
      await action();
      await load();
      onChanged();
    } catch (err) {
      setFailure(serverMessage(err, fallback));
      // Гонка за последнее место: ответ 409 — перечитываем актуальное состояние.
      await load();
    } finally {
      setBusy(false);
    }
  }

  const signups = detail?.signups ?? null;
  const status = detail?.status ?? event.status;
  const editable = status === 'PLANNED' || status === 'RUNNING';
  const beforeStart = status === 'PLANNED';
  const full = !!signups && signups.limit !== null && signups.takenCount >= signups.limit;
  const candidates = (members ?? []).filter(
    (member) => !signups?.signups.some((row) => row.memberId === member.id),
  );

  return (
    <section className="mt-4 border-t border-line pt-3" aria-label="Набор участников">
      <SectionTitle>Набор</SectionTitle>
      {error && <ErrorText>{error}</ErrorText>}
      {!signups && !error && <Muted>Загрузка состава…</Muted>}
      {signups && (
        <>
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <span className="tabular-nums">
              {signups.limit !== null
                ? `Занято мест: ${signups.takenCount}/${signups.limit}`
                : `Записано: ${signups.takenCount}`}
            </span>
            {status === 'FINISHED' || status === 'CANCELLED' ? (
              <Badge tone="neutral">Набор завершён</Badge>
            ) : full ? (
              <Badge tone="warning">Группа заполнена</Badge>
            ) : signups.signupOpen ? (
              <Badge tone="success">Запись открыта</Badge>
            ) : (
              <Badge tone="neutral">Запись закрыта</Badge>
            )}
          </p>
          {signups.signups.length === 0 ? (
            <Muted>Пока никто не записался.</Muted>
          ) : (
            <ul className="mt-2 flex flex-col gap-1">
              {signups.signups.map((row) => (
                <li key={row.id} className="flex min-w-0 items-center gap-2 text-sm">
                  <a className="min-w-0 break-words font-medium" href={`/profiles/${row.memberId}`}>
                    {row.nickname}
                  </a>
                  {row.createdById && <Muted>добавлен организатором</Muted>}
                  {canManage && editable && (
                    <Button
                      className="ml-auto px-2 py-1 text-xs"
                      aria-label={`Убрать из набора: ${row.nickname}`}
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () =>
                            api(`/events/${event.id}/signups/${row.memberId}`, {
                              method: 'DELETE',
                            }),
                          'Не удалось убрать участника из набора.',
                        )
                      }
                    >
                      Убрать
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {user?.memberId && beforeStart && (
            <div className="mt-3">
              {signups.mySignup ? (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => api(`/events/${event.id}/signup`, { method: 'DELETE' }),
                      'Не удалось отменить запись.',
                    )
                  }
                >
                  Отменить запись
                </Button>
              ) : signups.signupOpen && !full ? (
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => api(`/events/${event.id}/signup`, { method: 'POST' }),
                      'Не удалось записаться.',
                    )
                  }
                >
                  Записаться
                </Button>
              ) : (
                <Muted>{full ? 'Места закончились.' : 'Набор закрыт организатором.'}</Muted>
              )}
            </div>
          )}

          {canManage && editable && (
            <div className="mt-3 flex flex-col gap-2 border-t border-line/60 pt-3">
              {beforeStart && (
                <div>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () =>
                          api(`/events/${event.id}/signup`, {
                            method: 'PATCH',
                            body: JSON.stringify({ open: !signups.signupOpen }),
                          }),
                        'Не удалось изменить состояние набора.',
                      )
                    }
                  >
                    {signups.signupOpen ? 'Закрыть набор' : 'Открыть набор'}
                  </Button>
                </div>
              )}
              {adding ? (
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!memberId) return;
                    void run(
                      () =>
                        api(`/events/${event.id}/signups`, {
                          method: 'POST',
                          body: JSON.stringify({ memberId }),
                        }),
                      'Не удалось добавить участника.',
                    ).then(() => {
                      setMemberId('');
                      setAdding(false);
                    });
                  }}
                >
                  <Field label="Участник">
                    <Select
                      aria-label="Участник"
                      value={memberId}
                      onChange={(e) => setMemberId(e.target.value)}
                      disabled={busy}
                    >
                      <option value="">Выберите участника</option>
                      {candidates.map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.nickname}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button type="submit" variant="primary" disabled={busy || !memberId}>
                    Добавить
                  </Button>
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setAdding(false);
                      setMemberId('');
                    }}
                  >
                    Отмена
                  </Button>
                </form>
              ) : (
                <div>
                  <Button disabled={busy || members === null} onClick={() => setAdding(true)}>
                    Добавить участника
                  </Button>
                </div>
              )}
            </div>
          )}
        </>
      )}
      {failure && (
        <div role="alert" className="mt-2">
          <ErrorText>{failure}</ErrorText>
        </div>
      )}
    </section>
  );
}
