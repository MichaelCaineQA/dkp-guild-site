'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { Button, Field, Input } from './controls';
import { Card, ErrorText, Notice, SectionTitle } from './layout';
import { LoadError } from './pagination';

type Preferences = {
  outbid: boolean;
  won: boolean;
  wish: boolean;
  lotEnding: boolean;
  eventReminder: boolean;
};
type DiscordDmProfile = Preferences & {
  available: boolean;
  blocked: boolean;
  delivered: boolean;
  testStatus: 'PENDING' | 'SENT' | 'FAILED' | 'CANCELLED' | null;
};

const subscriptions = [
  ['outbid', 'Мою ставку перебили'],
  ['won', 'Я выиграл лот'],
  ['wish', 'Выставили желаемый предмет'],
  ['lotEnding', 'Лот скоро закончится'],
  ['eventReminder', 'Напоминать о моих ивентах'],
] as const;
const testStatusLabels = {
  PENDING: 'Тестовое сообщение ожидает отправки.',
  SENT: 'Тестовое сообщение отправлено.',
  FAILED: 'Не удалось отправить тестовое сообщение.',
  CANCELLED: 'Отправка тестового сообщения отменена.',
};

export function DiscordDmProfileCard() {
  const [profile, setProfile] = useState<DiscordDmProfile | null>(null);
  const [draft, setDraft] = useState<Preferences | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void api<DiscordDmProfile>('/discord/profile')
      .then((result) => {
        if (active) setProfile(result);
      })
      .catch((e: { status?: number }) => {
        if (active && e.status !== 403) setLoadError(true);
      });
    return () => {
      active = false;
    };
  }, [loadAttempt]);

  const testPending = profile?.testStatus === 'PENDING';
  const subscribed = !!profile && subscriptions.some(([key]) => profile[key]);
  useEffect(() => {
    if (!profile?.available || busy || (!testPending && !subscribed)) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const delay = testPending ? 2000 : 15000;
    const refresh = async () => {
      try {
        const result = await api<DiscordDmProfile>('/discord/profile');
        if (active) setProfile(result);
      } catch (e) {
        if (active && (e as { status?: number }).status === 403) setProfile(null);
      } finally {
        if (active) timer = setTimeout(() => void refresh(), delay);
      }
    };
    timer = setTimeout(() => void refresh(), delay);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [profile?.available, busy, testPending, subscribed]);

  if (loadError) {
    return (
      <Card>
        <SectionTitle>Личные уведомления Discord</SectionTitle>
        <LoadError
          message="Не удалось загрузить настройки Discord"
          onRetry={() => {
            setLoadError(false);
            setLoadAttempt((attempt) => attempt + 1);
          }}
        />
      </Card>
    );
  }
  if (!profile?.available) return null;

  const selection = draft ?? profile;
  const changed = subscriptions.some(([key]) => !!selection[key] !== !!profile[key]);

  async function act(action: 'save' | 'test') {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      if (action === 'save') {
        const { outbid, won, wish, lotEnding, eventReminder } = selection;
        const preferences = { outbid, won, wish, lotEnding, eventReminder };
        await api('/discord/profile/preferences', {
          method: 'PATCH',
          body: JSON.stringify({ ...preferences, reason: reason.trim() }),
        });
        setProfile((current) => current && { ...current, ...preferences });
        setDraft(null);
        setReason('');
        setSaved(true);
      } else {
        await api('/discord/profile/test', { method: 'POST' });
        setProfile((current) => current && { ...current, testStatus: 'PENDING' });
      }
    } catch (e) {
      if ((e as { status?: number }).status === 403) setProfile(null);
      setError(
        action === 'save'
          ? 'Не удалось сохранить подписки. Попробуйте ещё раз.'
          : 'Не удалось запросить тестовое сообщение. Попробуйте ещё раз.',
      );
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!busy && changed && reason.trim()) void act('save');
  }

  return (
    <Card>
      <SectionTitle>Личные уведомления Discord</SectionTitle>
      <form className="space-y-4" onSubmit={save}>
        <fieldset disabled={busy} className="grid gap-x-6 sm:flex sm:flex-wrap">
          <legend className="sr-only">Подписки на уведомления</legend>
          {subscriptions.map(([key, label]) => (
            <label key={key} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
              <input
                type="checkbox"
                role="switch"
                className="peer sr-only"
                checked={!!selection[key]}
                onChange={(event) => {
                  setSaved(false);
                  setDraft({ ...selection, [key]: event.target.checked });
                }}
              />
              <span
                aria-hidden="true"
                className="relative h-6 w-11 rounded-full border border-line bg-surface-elevated after:absolute after:start-1 after:top-1 after:size-3.5 after:rounded-full after:bg-text-secondary after:content-[''] peer-checked:border-cyan-accent peer-checked:after:translate-x-5 peer-checked:after:bg-cyan-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-cyan-accent peer-disabled:opacity-50"
              />
              {label}
            </label>
          ))}
        </fieldset>
        {changed && (
          <Field label="Причина изменения">
            <Input
              required
              maxLength={300}
              disabled={busy}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
        )}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {changed && (
            <Button type="submit" variant="primary" disabled={busy || !reason.trim()}>
              Сохранить подписки
            </Button>
          )}
          <Button type="button" disabled={busy || testPending} onClick={() => void act('test')}>
            Отправить тестовое сообщение
          </Button>
        </div>
        <div role="status" className="space-y-2 text-sm text-text-secondary">
          {profile.blocked ? (
            <Notice tone="danger">
              Личные сообщения недоступны. В Discord откройте «Настройки конфиденциальности» сервера
              гильдии и включите «Личные сообщения». Затем снова нажмите «Отправить тестовое
              сообщение».
            </Notice>
          ) : (
            <p>{profile.delivered ? 'Доставка подтверждена.' : 'Доставка ещё не подтверждена.'}</p>
          )}
          {profile.testStatus && <p>{testStatusLabels[profile.testStatus]}</p>}
          {saved && <p>Подписки сохранены.</p>}
        </div>
        {error && (
          <p role="alert">
            <ErrorText>{error}</ErrorText>
          </p>
        )}
      </form>
    </Card>
  );
}
