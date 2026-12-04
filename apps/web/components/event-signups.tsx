'use client';

import { useCallback, useEffect, useState } from 'react';
import type { DashboardEvent, EventSignupState } from '@dkp/shared';
import { api } from '../lib/api';
import { useSession } from './session-context';
import { Badge, Button, ErrorText, Field, Input, Muted, Pagination, SectionTitle } from './ui';
import { useClientPage } from '../lib/pagination';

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
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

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
  // записавшиеся листаются по страницам (#389): занятые места считаются по всему набору
  const listPage = useClientPage(signups?.signups ?? [], { resetKey: event.id });
  const status = detail?.status ?? event.status;
  const editable = status === 'PLANNED' || status === 'RUNNING';
  const beforeStart = status === 'PLANNED';
  const freePlaces =
    signups?.limit == null ? null : Math.max(0, signups.limit - signups.takenCount);
  const full = freePlaces === 0;
  const candidates = (members ?? []).filter(
    (member) => !signups?.signups.some((row) => row.memberId === member.id),
  );
  const query = search.trim().toLocaleLowerCase('ru');
  const matches = candidates.filter((member) =>
    member.nickname.toLocaleLowerCase('ru').includes(query),
  );
  const selected = candidates.filter((member) => selectedIds.includes(member.id));
  const limitReached = freePlaces !== null && selected.length >= freePlaces;
  const canAdd = selected.length > 0 && (freePlaces === null || selected.length <= freePlaces);

  function closePicker() {
    setAdding(false);
    setSearch('');
    setSelectedIds([]);
  }

  async function addSelected() {
    if (busy || !canAdd) return;
    setBusy(true);
    setFailure('');
    const added = new Set<string>();
    try {
      // Последовательные запросы используют общий лимит и аудит одиночного добавления.
      for (const member of selected) {
        await api(`/events/${event.id}/signups`, {
          method: 'POST',
          body: JSON.stringify({ memberId: member.id }),
        });
        added.add(member.id);
      }
      await load();
      closePicker();
      onChanged();
    } catch (err) {
      const message = serverMessage(err, 'Не удалось добавить выбранных игроков.');
      setFailure(added.size ? `Добавлено игроков: ${added.size}. ${message}` : message);
      setSelectedIds((ids) => ids.filter((id) => !added.has(id)));
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="mt-4 scroll-mt-24 border-t border-line pt-3"
      aria-label="Набор участников"
      id={`event-signups-${event.id}`}
      tabIndex={-1}
    >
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
              {listPage.rows.map((row) => (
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
          <Pagination
            {...listPage.pagination}
            label="Записавшиеся"
            hideOnSinglePage
            anchorId={`event-signups-${event.id}`}
          />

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
                  className="flex flex-col gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void addSelected();
                  }}
                >
                  <Field label="Поиск по нику">
                    <Input
                      type="search"
                      className="w-full"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      disabled={busy}
                      autoFocus
                    />
                  </Field>
                  {matches.length ? (
                    <fieldset
                      className="max-h-48 min-w-0 overflow-y-auto rounded-xl border border-line"
                      disabled={busy}
                    >
                      <legend className="sr-only">Доступные игроки</legend>
                      {matches.map((member) => {
                        const checked = selectedIds.includes(member.id);
                        return (
                          <label
                            key={member.id}
                            className="flex min-h-11 items-center gap-2 px-3 text-sm hover:bg-surface-hover"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!checked && limitReached}
                              onChange={(e) => {
                                const nextChecked = e.target.checked;
                                setSelectedIds((ids) =>
                                  nextChecked
                                    ? [...ids, member.id]
                                    : ids.filter((id) => id !== member.id),
                                );
                              }}
                            />
                            <span className="min-w-0 break-words">{member.nickname}</span>
                          </label>
                        );
                      })}
                    </fieldset>
                  ) : (
                    <Muted>{query ? 'Игроки не найдены.' : 'Нет доступных игроков.'}</Muted>
                  )}
                  <p className="text-sm text-secondary" aria-live="polite">
                    Выбрано: {selected.length}
                    {freePlaces !== null && ` · Свободно мест: ${freePlaces}`}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" variant="primary" disabled={busy || !canAdd}>
                      {busy ? 'Добавление…' : 'Добавить выбранных'}
                    </Button>
                    <Button type="button" disabled={busy} onClick={closePicker}>
                      Отмена
                    </Button>
                  </div>
                </form>
              ) : (
                <div>
                  <Button
                    disabled={busy || full || members === null}
                    onClick={() => setAdding(true)}
                  >
                    Добавить участников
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
