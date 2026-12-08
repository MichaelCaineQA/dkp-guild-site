'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  DEFAULT_RAID_LEAD_BONUS_PERCENT,
  canCreateEvent,
  createEventApiSchema,
  createEventSeriesSchema,
  generateSeriesEvents,
  EVENT_PARTICIPATION_LABELS,
  type EventParticipation,
  type SessionUser,
} from '@dkp/shared';
import { api } from '../lib/api';
import { Button, ErrorText, Field, Input, Muted, Select } from './ui';
import { EventScopeFields, type EventScopeGroup } from './event-scope-fields';
import type { EventScopeInput } from '@dkp/shared';

const DAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

export function CreateEventDialog({
  series = false,
  onClose,
  onCreated,
}: {
  series?: boolean;
  onClose: () => void;
  onCreated: (startsAt: Date, message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [user, setUser] = useState<SessionUser | null>(null);
  const canMandatory = !!user && !user.blocked && canCreateEvent(user, 'MANDATORY');
  const canVoluntary = !!user && !user.blocked && canCreateEvent(user, 'VOLUNTARY');
  const canCreate = canMandatory || canVoluntary;
  const [selectedMode, setSelectedMode] = useState<EventParticipation>('MANDATORY');
  const participation =
    canMandatory && canVoluntary ? selectedMode : canMandatory ? 'MANDATORY' : 'VOLUNTARY';
  const voluntary = participation === 'VOLUNTARY';
  const requiresRaidLead = !voluntary || (!!user?.isAdmin && !user.memberId);
  const [signupOpen, setSignupOpen] = useState(true);
  const [types, setTypes] = useState<Array<{ id: string; name: string }>>([]);
  const [members, setMembers] = useState<Array<{ id: string; nickname: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [groups, setGroups] = useState<EventScopeGroup[]>([]);
  const [scope, setScope] = useState<EventScopeInput>({ scope: 'GUILD', kpId: null, packId: null });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [start, setStart] = useState('');
  const [duration, setDuration] = useState('60');
  const [repeat, setRepeat] = useState<
    'NONE' | 'DAILY' | 'WEEKDAYS' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'
  >(series ? 'WEEKLY' : 'NONE');
  const [interval, setInterval] = useState('1');
  const [noEnd, setNoEnd] = useState(false);
  const [monthPattern, setMonthPattern] = useState<'DATE' | 'ORDINAL' | 'LAST'>('DATE');
  const [until, setUntil] = useState('');
  const repeating = !voluntary && repeat !== 'NONE';
  const [weekdays, setWeekdays] = useState<number[]>([]);

  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    Promise.all([
      // Ранг мог измениться после загрузки сессии в открытой вкладке.
      api<{ user: SessionUser | null }>('/auth/me', { cache: 'no-store' }),
      api<Array<{ id: string; name: string }>>('/event-types'),
      api<Array<{ id: string; nickname: string }>>('/members'),
      api<{ groups: EventScopeGroup[] }>('/org/roster'),
    ])
      .then(([session, eventTypes, roster, org]) => {
        if (active) {
          setUser(session.user);
          setTypes(eventTypes);
          setMembers(roster);
          setGroups(org.groups);
        }
      })
      .catch(() => {
        if (active)
          setError(
            'Не удалось загрузить типы ивентов и состав. Закройте форму и попробуйте снова.',
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const startsAt = new Date(start);
  const endsAt = new Date(startsAt.getTime() + Number(duration) * 60_000);
  const selectedWeekdays = [...new Set([...weekdays, startsAt.getDay()])];
  const offsetMinutes = Number.isFinite(startsAt.getTime()) ? -startsAt.getTimezoneOffset() : 0;
  const untilDate = noEnd ? null : new Date(`${until}T23:59:59.999`);
  const previewInput = createEventSeriesSchema.safeParse({
    name: 'Предпросмотр серии',
    eventTypeId: 'preview',
    raidLeadId: 'preview',
    mode: 'PVE',
    dkpReward: 1,
    startsAt,
    endsAt,
    repeat: repeating ? repeat : 'WEEKLY',
    until: untilDate,
    weekdays: selectedWeekdays,
    interval: repeat === 'WEEKDAYS' ? 1 : Number(interval),
    offsetMinutes,
    monthPattern,
  });
  let slots: ReturnType<typeof generateSeriesEvents> = [];
  let previewError = '';
  if (repeating && previewInput.success && endsAt > startsAt) {
    try {
      slots = generateSeriesEvents(previewInput.data, {
        from: startsAt,
        to: new Date(startsAt.getTime() + 30 * 86400000),
      });
    } catch (error) {
      previewError = error instanceof Error ? error.message : 'Некорректная серия';
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loading || !canCreate) return;
    setError('');
    const data = new FormData(event.currentTarget);
    const input = {
      ...(voluntary ? { scope: 'GUILD', kpId: null, packId: null } : scope),
      name: data.get('name'),
      eventTypeId: data.get('eventTypeId'),
      mode: data.get('mode'),
      participation,
      ...(requiresRaidLead ? { raidLeadId: data.get('raidLeadId') } : {}),
      ...(voluntary
        ? {
            ...(Number(data.get('signupLimit')) > 0
              ? { signupLimit: Number(data.get('signupLimit')) }
              : {}),
            signupOpen,
          }
        : {
            dkpReward: Number(data.get('dkpReward')),
            raidLeadBonusPercent: Number(data.get('raidLeadBonusPercent')),
          }),
      startsAt,
      endsAt,
      place: data.get('place'),
      notes: data.get('notes'),
      ...(repeating
        ? {
            repeat,
            until: untilDate,
            ...(untilDate && { untilOffsetMinutes: -untilDate.getTimezoneOffset() }),
            weekdays: selectedWeekdays,
            interval: repeat === 'WEEKDAYS' ? 1 : Number(interval),
            offsetMinutes,
            monthPattern,
          }
        : {}),
    };
    const parsed = (repeating ? createEventSeriesSchema : createEventApiSchema).safeParse(input);
    if (!parsed.success || !(endsAt > startsAt) || !!previewError) {
      setError(
        voluntary
          ? 'Проверьте обязательные поля, дату, длительность и лимит мест.'
          : 'Проверьте обязательные поля, дату, длительность и целую положительную плату ДКП.',
      );
      return;
    }
    setBusy(true);
    try {
      await api(repeating ? '/events/series' : '/events', {
        method: 'POST',
        body: JSON.stringify(parsed.data),
      });
      onCreated(
        startsAt,
        repeating ? (noEnd ? 'Создана серия без даты окончания' : 'Серия создана') : 'Ивент создан',
      );
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(
        status === 403
          ? 'Нет прав на создание ивентов.'
          : status === 404
            ? 'Тип ивента или рейд-лид больше недоступен. Откройте форму заново.'
            : 'Не удалось создать ивент. Проверьте расписание перед повторной отправкой.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="create-event-title"
      className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-xl border border-line-subtle bg-surface-elevated p-5 text-primary shadow-[0_24px_64px_rgba(2,5,16,0.65)] shadow-glow-purple backdrop:bg-black/70"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="mb-4 flex items-start justify-between gap-2">
        <h2 id="create-event-title" className="text-xl font-semibold">
          Создать ивент
        </h2>
        <button
          type="button"
          aria-label="Закрыть окно"
          disabled={busy}
          onClick={onClose}
          className="-mr-2 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xl leading-none text-secondary hover:bg-surface-muted hover:text-primary"
        >
          ×
        </button>
      </div>
      {loading && <p>Загрузка справочников…</p>}
      {!loading && !error && !canCreate && <ErrorText>Нет прав на создание ивентов.</ErrorText>}
      <form onSubmit={submit} className="flex flex-col gap-4">
        <fieldset disabled={busy || loading || !canCreate} className="flex min-w-0 flex-col gap-4">
          <Field label="Название">
            <Input name="name" required maxLength={120} />
          </Field>
          <Field label="Тип ивента">
            <Select name="eventTypeId" required defaultValue="">
              <option value="" disabled>
                Выберите тип
              </option>
              {types.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Режим">
            <Select name="mode">
              <option value="PVE">PvE</option>
              <option value="PVP">PvP</option>
            </Select>
          </Field>
          {canCreate && (
            <Field label="Режим участия">
              <Select
                name="participation"
                value={participation}
                disabled={!canMandatory || !canVoluntary}
                onChange={(e) => {
                  const value = e.target.value as EventParticipation;
                  setSelectedMode(value);
                  if (value === 'VOLUNTARY') {
                    // Добровольный ивент — единичный и для всей гильдии (план 2.1).
                    setRepeat('NONE');
                    setScope({ scope: 'GUILD', kpId: null, packId: null });
                  }
                }}
              >
                {canMandatory && (
                  <option value="MANDATORY">{EVENT_PARTICIPATION_LABELS.MANDATORY}</option>
                )}
                {canVoluntary && (
                  <option value="VOLUNTARY">{EVENT_PARTICIPATION_LABELS.VOLUNTARY}</option>
                )}
              </Select>
            </Field>
          )}
          {voluntary && (
            <Muted>
              Открытый набор без обязаловки: без платы ДКП и повторов, для всей гильдии.
              {requiresRaidLead
                ? ' Выберите рейд-лида из состава гильдии.'
                : ' Организатором станете вы.'}
            </Muted>
          )}
          <Field label="Начало">
            <Input
              type="datetime-local"
              required
              value={start}
              onChange={(e) => {
                const next = e.target.value;
                const previousDay = start.slice(0, 10);
                setStart(next);
                if (!until || until === previousDay) setUntil(next.slice(0, 10));
              }}
            />
          </Field>
          <Muted>Время в вашей таймзоне: {Intl.DateTimeFormat().resolvedOptions().timeZone}.</Muted>
          <Field label="Длительность, минут">
            <Input
              type="number"
              required
              min="1"
              step="1"
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
            />
          </Field>
          {!voluntary && (
            <>
              <Field label="Плата ДКП">
                <Input name="dkpReward" type="number" required min="1" step="1" />
              </Field>
              <Field label="Бонус РЛ, %">
                <Input
                  name="raidLeadBonusPercent"
                  type="number"
                  required
                  min="0"
                  max="100"
                  step="1"
                  defaultValue={DEFAULT_RAID_LEAD_BONUS_PERCENT}
                />
              </Field>
            </>
          )}
          {requiresRaidLead && (
            <Field label="Рейд-лид">
              <Select name="raidLeadId" required defaultValue="">
                <option value="" disabled>
                  Выберите участника
                </option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.nickname}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {!voluntary && <EventScopeFields value={scope} groups={groups} onChange={setScope} />}
          {voluntary && (
            <>
              <Field label="Лимит мест (необязательно)">
                <Input name="signupLimit" type="number" min="1" step="1" />
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="signupOpen"
                  checked={signupOpen}
                  onChange={(e) => setSignupOpen(e.target.checked)}
                />
                Открытая запись
              </label>
            </>
          )}
          <Field label="Место сбора">
            <Input name="place" maxLength={200} />
          </Field>
          <Field label="Заметки">
            <Input name="notes" maxLength={2000} />
          </Field>
          {!voluntary && (
            <Field label="Повторять">
              <Select value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)}>
                <option value="NONE">Нет</option>
                <option value="DAILY">Ежедневно</option>
                <option value="WEEKDAYS">По будням</option>
                <option value="WEEKLY">Еженедельно</option>
                <option value="MONTHLY">Ежемесячно</option>
                <option value="YEARLY">Ежегодно</option>
              </Select>
            </Field>
          )}
          {repeating && (
            <>
              <Field label="Интервал">
                <Input
                  type="number"
                  min="1"
                  max="99"
                  step="1"
                  value={repeat === 'WEEKDAYS' ? '1' : interval}
                  disabled={repeat === 'WEEKDAYS'}
                  onChange={(e) => setInterval(e.target.value)}
                />
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={noEnd}
                  onChange={(e) => setNoEnd(e.target.checked)}
                />
                Без даты окончания
              </label>
              {!noEnd && (
                <Field label="Дата окончания серии">
                  <Input
                    type="date"
                    required
                    min={start.slice(0, 10)}
                    value={until}
                    onChange={(e) => setUntil(e.target.value)}
                  />
                </Field>
              )}
              {repeat === 'WEEKLY' && (
                <fieldset>
                  <legend className="mb-2 text-sm">Дни недели</legend>
                  <div className="flex flex-wrap gap-3">
                    {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                      <label key={day} className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={weekdays.includes(day) || day === startsAt.getDay()}
                          disabled={day === startsAt.getDay()}
                          onChange={(e) =>
                            setWeekdays(
                              e.target.checked
                                ? [...weekdays, day]
                                : weekdays.filter((value) => value !== day),
                            )
                          }
                        />
                        {DAYS[day]}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              {(repeat === 'MONTHLY' || repeat === 'YEARLY') && (
                <Field label="Шаблон месяца">
                  <Select
                    value={monthPattern}
                    onChange={(e) => setMonthPattern(e.target.value as typeof monthPattern)}
                  >
                    <option value="DATE">Число месяца</option>
                    <option value="ORDINAL">Порядковый день недели</option>
                    <option value="LAST">Последний такой день недели</option>
                  </Select>
                </Field>
              )}
              <Muted>
                День первого ивента включён. Предпросмотр показывает только ближайшие 31 день.
              </Muted>
              {previewError && <ErrorText>{previewError}</ErrorText>}
              {slots.length > 0 && (
                <details>
                  <summary>Ближайшие повторения ({slots.length})</summary>
                  <ul className="mt-2 max-h-40 overflow-y-auto text-sm">
                    {slots.map((slot) => (
                      <li key={slot.startsAt.toISOString()}>
                        {slot.startsAt.toLocaleString('ru-RU')}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </fieldset>
        {!loading && (!types.length || (requiresRaidLead && !members.length)) && (
          <Muted>Для создания нужны тип ивента и хотя бы один участник гильдии.</Muted>
        )}
        {error && (
          <div role="alert">
            <ErrorText>{error}</ErrorText>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            variant="primary"
            disabled={
              busy ||
              loading ||
              !types.length ||
              (requiresRaidLead && !members.length) ||
              !!previewError
            }
          >
            {busy ? 'Сохранение…' : 'Принять'}
          </Button>
          <Button type="button" disabled={busy} onClick={onClose}>
            Закрыть
          </Button>
        </div>
      </form>
    </dialog>
  );
}
