'use client';

import { useEffect, useState, type FormEvent } from 'react';
import type { DashboardEvent, EventScopeInput } from '@dkp/shared';
import { api } from '../lib/api';
import { Button, ErrorText, Field, Input, Modal, Select } from './ui';
import { EventScopeFields, type EventScopeGroup } from './event-scope-fields';

type Scope = 'INSTANCE' | 'SERIES';
const localInput = (iso: string) => {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const timeOf = (iso: string) => localInput(iso).slice(11, 16);

export function EditRecurringEventDialog({
  event,
  canReassignRaidLead,
  onClose,
  onChanged,
}: {
  event: DashboardEvent;
  canReassignRaidLead: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [scope, setScope] = useState<Scope>('INSTANCE');
  const [name, setName] = useState(event.name);
  const [eventTypeId, setEventTypeId] = useState(event.eventTypeId);
  const [raidLeadId, setRaidLeadId] = useState(event.raidLeadId);
  const [composition, setComposition] = useState<EventScopeInput>({
    scope: event.scope,
    kpId: event.kpId,
    packId: event.packId,
  });
  const [catalogs, setCatalogs] = useState<{
    types: Array<{ id: string; name: string }>;
    members: Array<{ id: string; nickname: string }>;
    groups: EventScopeGroup[];
  }>();
  const [catalogError, setCatalogError] = useState(false);
  const [mode, setMode] = useState(event.mode);
  const [place, setPlace] = useState(event.place ?? '');
  const [notes, setNotes] = useState(event.notes ?? '');
  const [reward, setReward] = useState(String(event.dkpReward));
  const [startsAt, setStartsAt] = useState(localInput(event.startsAt));
  const [seriesTime, setSeriesTime] = useState(timeOf(event.startsAt));
  const [duration, setDuration] = useState(
    String((+new Date(event.endsAt) - +new Date(event.startsAt)) / 60000),
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([
      api<Array<{ id: string; name: string }>>('/event-types'),
      api<{ groups: EventScopeGroup[] }>('/org/roster'),
      canReassignRaidLead ? api<Array<{ id: string; nickname: string }>>('/members') : [],
    ])
      .then(([types, org, members]) => {
        if (active) setCatalogs({ types, groups: org.groups, members });
      })
      .catch(() => {
        if (active) setCatalogError(true);
      });
    return () => {
      active = false;
    };
  }, [canReassignRaidLead]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const body: Record<string, unknown> = {};
    if (name !== event.name) body.name = name;
    if (eventTypeId !== event.eventTypeId) body.eventTypeId = eventTypeId;
    if (raidLeadId !== event.raidLeadId) body.raidLeadId = raidLeadId;
    if (
      composition.scope !== event.scope ||
      composition.kpId !== event.kpId ||
      composition.packId !== event.packId
    )
      Object.assign(body, composition);
    if (mode !== event.mode) body.mode = mode;
    if (place !== (event.place ?? '')) body.place = place || null;
    if (notes !== (event.notes ?? '')) body.notes = notes || null;
    if (Number(reward) !== event.dkpReward) body.dkpReward = Number(reward);
    if (scope === 'INSTANCE') {
      const start = new Date(startsAt);
      const end = new Date(+start + Number(duration) * 60000);
      const startChanged = startsAt !== localInput(event.startsAt);
      const durationChanged =
        Number(duration) !== (+new Date(event.endsAt) - +new Date(event.startsAt)) / 60000;
      if (startChanged) body.startsAt = start.toISOString();
      if (startChanged || durationChanged) body.endsAt = end.toISOString();
    } else {
      const old = timeOf(event.startsAt);
      if (seriesTime !== old) {
        const [h1, m1] = old.split(':').map(Number);
        const [h2, m2] = seriesTime.split(':').map(Number);
        body.seriesTimeShiftMinutes = h2 * 60 + m2 - (h1 * 60 + m1);
      }
      if (Number(duration) !== (+new Date(event.endsAt) - +new Date(event.startsAt)) / 60000)
        body.seriesDurationMinutes = Number(duration);
      body.editScope = 'SERIES';
    }
    setBusy(true);
    setError('');
    try {
      await api(`/events/${event.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      onChanged();
    } catch {
      setError('Не удалось изменить ивент. Проверьте права и статус серии.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Изменить ивент" onClose={() => !busy && onClose()} wide>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Изменить">
          <Select value={scope} onChange={(e) => setScope(e.target.value as Scope)} disabled={busy}>
            <option value="INSTANCE">Этот ивент</option>
            <option value="SERIES">Всю серию</option>
          </Select>
        </Field>
        {scope === 'SERIES' && (
          <p className="text-sm text-secondary">
            Изменения затронут все запланированные события серии.
          </p>
        )}
        <Field label="Название">
          <Input
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
          />
        </Field>
        <Field label="Тип ивента">
          <Select
            value={eventTypeId}
            onChange={(e) => setEventTypeId(e.target.value)}
            disabled={busy || !catalogs}
          >
            {(!catalogs || !catalogs.types.some((type) => type.id === event.eventTypeId)) && (
              <option value={event.eventTypeId}>{event.eventTypeName}</option>
            )}
            {catalogs?.types.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Режим">
          <Select
            value={mode}
            onChange={(e) => setMode(e.target.value as typeof mode)}
            disabled={busy}
          >
            <option value="PVE">PvE</option>
            <option value="PVP">PvP</option>
          </Select>
        </Field>
        {canReassignRaidLead && (
          <Field label="Рейд-лид">
            <Select
              value={raidLeadId}
              onChange={(e) => setRaidLeadId(e.target.value)}
              disabled={busy || !catalogs}
            >
              {(!catalogs ||
                !catalogs.members.some((member) => member.id === event.raidLeadId)) && (
                <option value={event.raidLeadId}>{event.raidLeadName}</option>
              )}
              {catalogs?.members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.nickname}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {catalogs && (
          <fieldset disabled={busy} className="space-y-4">
            <EventScopeFields
              value={composition}
              groups={catalogs.groups}
              onChange={setComposition}
            />
          </fieldset>
        )}
        {catalogError && <ErrorText>Не удалось загрузить справочники и состав.</ErrorText>}
        <Field label="Место">
          <Input
            maxLength={200}
            value={place}
            onChange={(e) => setPlace(e.target.value)}
            disabled={busy}
          />
        </Field>
        <Field label="Заметки">
          <Input
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            disabled={busy}
          />
        </Field>
        <Field label="Плата ДКП">
          <Input
            type="number"
            required
            min="1"
            step="1"
            value={reward}
            onChange={(e) => setReward(e.target.value)}
            disabled={busy}
          />
        </Field>
        {scope === 'INSTANCE' ? (
          <Field label="Начало">
            <Input
              type="datetime-local"
              required
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
              disabled={busy}
            />
          </Field>
        ) : (
          <Field label="Время начала">
            <Input
              type="time"
              required
              value={seriesTime}
              onChange={(e) => setSeriesTime(e.target.value)}
              disabled={busy}
            />
          </Field>
        )}
        <Field label="Длительность, минут">
          <Input
            type="number"
            required
            min="1"
            step="1"
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
            disabled={busy}
          />
        </Field>
        {error && (
          <div role="alert">
            <ErrorText>{error}</ErrorText>
          </div>
        )}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? 'Сохранение…' : 'Сохранить'}
          </Button>
          <Button type="button" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
        </div>
      </form>
    </Modal>
  );
}
