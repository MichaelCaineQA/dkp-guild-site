'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Button, Field, Input } from './controls';
import { Card, SectionTitle } from './layout';

type TelegramProfile = {
  available: boolean;
  status: 'DISCONNECTED' | 'LINK_PENDING' | 'CONFIRMATION_PENDING' | 'CONNECTED' | 'BLOCKED';
  outbid: boolean;
  won: boolean;
  botUrl: string | null;
  testStatus: 'PENDING' | 'SENT' | 'FAILED' | 'CANCELLED' | null;
};

export function TelegramProfileCard() {
  const [state, setState] = useState<TelegramProfile | null>(null);
  const [preferences, setPreferences] = useState<{ outbid: boolean; won: boolean } | null>(null);
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const load = useCallback(async () => {
    const result = await api<TelegramProfile>('/telegram/profile');
    setState(result);
  }, []);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const result = await api<TelegramProfile>('/telegram/profile');
        if (active) setState(result);
      } catch {
        if (active) setState(null);
      }
    };
    void refresh();
    return () => {
      active = false;
    };
  }, []);

  const pending =
    state?.status === 'LINK_PENDING' ||
    state?.status === 'CONFIRMATION_PENDING' ||
    state?.testStatus === 'PENDING';
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      void load().catch(() => undefined);
    }, 4000);
    return () => clearInterval(timer);
  }, [pending, load]);

  async function act(path: string, method: string, body?: object) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
      await load();
      if (path.endsWith('/confirm') || path.endsWith('/unlink')) {
        setLinkUrl('');
        setCode('');
      }
      if (!path.endsWith('/test')) setPreferences(null);
      setReason('');
      if (!path.endsWith('/test')) setMessage('Настройки Telegram обновлены');
    } catch (e) {
      setError(
        (e as { body?: { message?: string } }).body?.message ?? 'Не удалось выполнить действие',
      );
    } finally {
      setBusy(false);
    }
  }

  async function issueLink() {
    setBusy(true);
    setError('');
    setMessage('');
    setLinkUrl('');
    setCode('');
    try {
      const { url } = await api<{ url: string }>('/telegram/profile/link', { method: 'POST' });
      setLinkUrl(url);
      await load();
    } catch {
      setError('Не удалось создать ссылку привязки');
    } finally {
      setBusy(false);
    }
  }

  if (!state?.available) return null;
  const canUnlink = state.status !== 'DISCONNECTED';
  const canSendTest = state.status === 'CONNECTED' || state.status === 'BLOCKED';
  const canIssueLink = !canSendTest;
  const reasonValid = reason.trim().length > 0;
  const selection = preferences ?? { outbid: state.outbid, won: state.won };
  const unlink = () => void act('/telegram/profile/unlink', 'POST', { reason: reason.trim() });
  return (
    <Card>
      <SectionTitle>Уведомления Telegram</SectionTitle>
      {canIssueLink && (
        <Button disabled={busy} onClick={() => void issueLink()}>
          {state.status === 'DISCONNECTED' ? 'Привязать Telegram' : 'Создать новую ссылку'}
        </Button>
      )}
      {state.status === 'LINK_PENDING' && (
        <>
          {linkUrl && (
            <a
              className="text-accent hover:underline"
              href={linkUrl}
              target="_blank"
              rel="noreferrer"
            >
              Перейти в Telegram
            </a>
          )}
          <p role="status">Ожидаем подтверждение привязки в Telegram…</p>
        </>
      )}
      {state.status === 'CONFIRMATION_PENDING' && (
        <>
          <p>Введите шестизначный код, который бот прислал в Telegram.</p>
          <Field label="Код подтверждения">
            <Input
              aria-label="Код подтверждения"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
        </>
      )}
      {state.status === 'CONNECTED' && (
        <>
          <p>Telegram привязан.</p>
          <label className="block">
            <input
              type="checkbox"
              checked={selection.outbid}
              onChange={(e) => setPreferences({ ...selection, outbid: e.target.checked })}
            />{' '}
            Мою ставку перебили
          </label>
          <label className="block">
            <input
              type="checkbox"
              checked={selection.won}
              onChange={(e) => setPreferences({ ...selection, won: e.target.checked })}
            />{' '}
            Я выиграл лот
          </label>
        </>
      )}
      {state.status === 'BLOCKED' && (
        <>
          <p>
            Бот не может отправлять вам сообщения. Откройте бота и запустите его, затем проверьте
            связь.
          </p>
          {state.botUrl && (
            <a
              className="text-accent hover:underline"
              href={state.botUrl}
              target="_blank"
              rel="noreferrer"
            >
              Открыть бота
            </a>
          )}
        </>
      )}
      {canUnlink && (
        <div className="my-3">
          <Field label="Комментарий">
            <Input
              aria-label="Комментарий"
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {state.status === 'CONFIRMATION_PENDING' && (
          <Button
            disabled={busy || code.length !== 6 || !reasonValid}
            onClick={() =>
              void act('/telegram/profile/confirm', 'POST', { code, reason: reason.trim() })
            }
          >
            Подтвердить
          </Button>
        )}
        {state.status === 'CONNECTED' && (
          <Button
            disabled={busy || !reasonValid}
            onClick={() =>
              void act('/telegram/profile/preferences', 'PATCH', {
                ...selection,
                reason: reason.trim(),
              })
            }
          >
            Сохранить уведомления
          </Button>
        )}
        {canSendTest && (
          <Button
            disabled={busy || state.testStatus === 'PENDING'}
            onClick={() => void act('/telegram/profile/test', 'POST')}
          >
            Отправить тестовое сообщение
          </Button>
        )}
        {canUnlink && (
          <Button variant="danger" disabled={busy || !reasonValid} onClick={unlink}>
            {canSendTest ? 'Отключить Telegram' : 'Отменить привязку'}
          </Button>
        )}
      </div>
      {state.testStatus && (
        <p className="mt-3" role="status">
          Проверка:{' '}
          {state.testStatus === 'PENDING'
            ? 'ожидает отправки'
            : state.testStatus === 'SENT'
              ? 'отправлено'
              : state.testStatus === 'FAILED'
                ? 'не удалось отправить'
                : 'отменена'}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </Card>
  );
}
