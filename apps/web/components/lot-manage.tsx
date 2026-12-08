'use client';

import { useState } from 'react';
import {
  assignWinnerSchema,
  cancelLotSchema,
  closeLotEarlySchema,
  extendLotSchema,
  restartLotSchema,
  LOT_MANAGE_LIMITS,
  type LotHandoffResult,
  type LotManageResult,
  type LotStatus,
  type LotTimerKind,
} from '@dkp/shared';
import { api } from '../lib/api';
import { createRequestId } from '../lib/request-id';
import { Button, ConfirmDialog, ErrorText, Field, Input, Muted, Modal, Select } from './ui';

/** Ручное действие с лотом (issue #96, #386): вид и лот, с которым работаем. */
export type LotManageKind = 'extend' | 'cancel' | 'restart' | 'close' | 'award';

/** Лот, с которым работает диалог: предмет — в заголовке, таймер — в пояснении. */
export interface LotManageTarget {
  lotId: string;
  itemName: string;
  lotStatus: LotStatus;
  timerKind: LotTimerKind;
}

interface ManageState extends LotManageTarget {
  kind: LotManageKind;
}

export interface LotManageValues {
  minutes: string;
  winnerId: string;
  price: string;
}

const EMPTY_VALUES: LotManageValues = { minutes: '5', winnerId: '', price: '0' };

const REASON_PLACEHOLDERS: Record<LotManageKind, string> = {
  extend: 'Например: игроки просят ещё время',
  cancel: 'Например: предмет выставлен ошибочно',
  restart: 'Например: договорились переиграть торги',
  close: 'Например: ставки сделаны, тянуть некуда',
  award: 'Например: договорились передать щит танку',
};

export const LOT_MANAGE_TITLES: Record<LotManageKind, string> = {
  extend: 'Продлить лот',
  cancel: 'Отменить лот',
  restart: 'Начать лот заново',
  close: 'Завершить досрочно',
  award: 'Назначить победителя',
};

export const LOT_MANAGE_BUTTONS: Record<LotManageKind, string> = {
  extend: 'Продлить',
  cancel: 'Отменить лот',
  restart: 'Начать заново',
  close: 'Завершить торги',
  award: 'Назначить победителя',
};

/** Пояснение в окне подтверждения: что произойдёт с лотом и ставками. */
export function lotManageHint(
  kind: LotManageKind,
  lot: Pick<LotManageTarget, 'lotStatus' | 'timerKind'>,
): string {
  switch (kind) {
    case 'extend':
      return 'Время прибавляется к текущему окончанию торгов.';
    case 'cancel':
      return (
        'Лот закрывается отменённым: ставки сгорают, замороженные очки возвращаются игрокам, ' +
        'списаний нет. Отменённый лот больше не меняется.'
      );
    case 'restart':
      return (
        'Ставки прежнего раунда снимаются, замороженные очки возвращаются игрокам. ' +
        'Следующая ставка принимается от стартовой цены; победитель не определяется, списаний нет. ' +
        (lot.timerKind === 'FIRST_BID'
          ? 'Живая раздача снова ждёт первой ставки — таймер торгов пойдёт от неё.'
          : 'Длинный лот отсчитывает исходную длительность от перезапуска.')
      );
    case 'close':
      return (
        'Побеждает автор ведущей ставки — списание как при обычном завершении, ' +
        'предмет ждёт выдачи. Если ставок нет, лот закроется без победителя.'
      );
    case 'award':
      return lot.lotStatus === 'OPEN'
        ? 'Торги останавливаются: получатель — любой игрок, цена любая (может уйти в минус), без наценки. Предмет ждёт выдачи.'
        : 'Прежнему победителю возвращается уплаченная сумма новой записью журнала, получение переходит новому — предмет снова ждёт выдачи.';
  }
}

/**
 * Тело запроса ручного действия — по схеме shared, той же, что проверяет
 * сервер. Возвращает либо готовый payload, либо текст ошибки первого поля.
 */
export function lotManagePayload(
  kind: LotManageKind,
  reason: string,
  values: LotManageValues,
): { payload: Record<string, unknown> } | { error: string } {
  if (kind === 'extend') {
    const parsed = extendLotSchema.safeParse({
      extendSec: Number(values.minutes) * 60,
      comment: reason,
    });
    return parsed.success
      ? { payload: parsed.data }
      : { error: parsed.error.issues[0]?.message ?? 'Проверьте поля' };
  }
  if (kind === 'award') {
    const parsed = assignWinnerSchema.safeParse({
      requestId: createRequestId(),
      winnerId: values.winnerId,
      price: Number(values.price),
      comment: reason,
    });
    return parsed.success
      ? { payload: parsed.data }
      : { error: parsed.error.issues[0]?.message ?? 'Выберите получателя и цену' };
  }
  const parsed = { cancel: cancelLotSchema, restart: restartLotSchema, close: closeLotEarlySchema }[
    kind
  ].safeParse({ comment: reason });
  return parsed.success
    ? { payload: parsed.data }
    : { error: parsed.error.issues[0]?.message ?? 'Укажите причину действия' };
}

/** Короткий итог ручного действия для уведомления. */
export function describeLotManage(kind: LotManageKind, result: LotManageResult): string {
  if (result.repeated) return 'Назначение уже было применено — данные не менялись.';
  if (kind === 'extend') {
    return `Лот продлён до ${new Date(result.lot.endsAt ?? Date.now()).toLocaleString('ru-RU')}.`;
  }
  if (kind === 'cancel') return 'Лот отменён: заморозки сняты, списаний нет.';
  if (kind === 'restart') {
    return 'Торги начаты заново: ставки прежнего раунда сняты, замороженные очки возвращены.';
  }
  if (kind === 'close') {
    return result.winner
      ? `Торги окончены: победитель ${result.winner.memberName}, списано ${result.winner.finalPrice} ДКП. Предмет ждёт выдачи.`
      : 'Лот завершён без ставок — предмет остаётся в гильдии.';
  }
  const refund = result.refund
    ? ` Прежнему победителю возвращено ${result.refund.amount} ДКП.`
    : '';
  return `Победитель: ${result.winner?.memberName ?? '—'} за ${result.winner?.finalPrice ?? 0} ДКП.${refund}${
    result.lot.status === 'PENDING_HANDOFF' ? ' Предмет ждёт выдачи.' : ''
  }`;
}

function errorMessage(error: unknown, fallback: string): string {
  const body = (error as { body?: { message?: string | string[] } }).body;
  const message = Array.isArray(body?.message) ? body.message[0] : body?.message;
  return message ?? fallback;
}

/** Лот в ожидании выдачи, по которому подтверждаем передачу предмета (#388). */
export interface LotHandoffTarget {
  lotId: string;
  itemName: string;
  winnerId: string;
  winnerName: string;
  finalPrice: number;
}

/** Короткий итог подтверждения выдачи для уведомления. */
export function describeLotHandoff(result: LotHandoffResult): string {
  if (result.repeated) return 'Выдача уже была отмечена — данные не менялись.';
  const winner = result.winner;
  return winner
    ? `Выдача отмечена: предмет получил ${winner.memberName} за ${winner.finalPrice} ДКП.`
    : 'Выдача отмечена.';
}

/**
 * Подтверждение фактической передачи предмета лота в ожидании выдачи
 * (issue #388): одно окно подтверждения для карточки списка и открытой
 * карточки лота. Причина не нужна — в аудит попадают автор, время и
 * получатель; отказ сервера остаётся в окне (победителя могли переназначить).
 *
 * onDone вызывается после успешного подтверждения, onError — после отказа
 * сервера (статус или получатель лота могли измениться — список перечитывается).
 */
export function useLotHandoff({
  onDone,
  onError,
}: {
  onDone: (result: LotHandoffResult) => void | Promise<void>;
  onError?: () => void;
}) {
  const [target, setTarget] = useState<LotHandoffTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    if (!busy) setTarget(null);
  };

  const confirm = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<LotHandoffResult>(`/auctions/${target.lotId}/handoff`, {
        method: 'POST',
        body: JSON.stringify({ winnerId: target.winnerId }),
      });
      setTarget(null);
      await onDone(result);
    } catch (err) {
      setError(errorMessage(err, 'Не удалось отметить выдачу — обновите список и повторите'));
      onError?.();
    } finally {
      setBusy(false);
    }
  };

  const dialog = target ? (
    <ConfirmDialog
      title={`Отметить выдачу: ${target.itemName}`}
      confirmLabel="Отметить выдачу"
      busy={busy}
      error={error}
      onConfirm={() => void confirm()}
      onCancel={close}
    >
      <div>
        Подтвердите, что предмет передан игроку{' '}
        <strong>
          {target.winnerName} за {target.finalPrice} ДКП
        </strong>
        . Ставки и списание не меняются, отметка попадает в аудит.
      </div>
    </ConfirmDialog>
  ) : null;

  return { open: setTarget, busy, dialog };
}

/**
 * Ручные действия с лотом (issue #96, #386, план 6, п. 8): одно состояние
 * и один диалог для страницы проведения и карточки аукциона — действие
 * требует подтверждения и причины, запрос уходит по схеме shared, ошибка
 * сервера остаётся в окне без потери введённого.
 *
 * onDone вызывается после успешного действия (подтвердить и перечитать),
 * onError — после отказа сервера (статус лота мог измениться).
 */
export function useLotManage({
  onDone,
  onError,
}: {
  onDone: (kind: LotManageKind, result: LotManageResult) => void | Promise<void>;
  onError?: (kind: LotManageKind) => void;
}) {
  const [manage, setManage] = useState<ManageState | null>(null);
  const [values, setValues] = useState<LotManageValues>(EMPTY_VALUES);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [members, setMembers] = useState<Array<{ id: string; nickname: string }>>([]);

  const openManage = async (kind: LotManageKind, lot: LotManageTarget) => {
    setError(null);
    setReason('');
    setValues(EMPTY_VALUES);
    setManage({ kind, ...lot });
    if (kind === 'award' && members.length === 0) {
      try {
        setMembers(await api<Array<{ id: string; nickname: string }>>('/members'));
      } catch {
        setError('Не удалось загрузить состав гильдии');
      }
    }
  };

  const closeManage = () => {
    if (!busy) setManage(null);
  };

  /** Подтверждение: валидация схемой, запрос на сервер, результат наружу. */
  const confirmManage = async () => {
    if (!manage) return;
    const built = lotManagePayload(manage.kind, reason, values);
    if ('error' in built) {
      setError(built.error);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const result = await api<LotManageResult>(`/auctions/${manage.lotId}/${manage.kind}`, {
        method: 'POST',
        body: JSON.stringify(built.payload),
      });
      setManage(null);
      await onDone(manage.kind, result);
    } catch (err) {
      setError(errorMessage(err, 'Действие не выполнено — обновите список и повторите'));
      onError?.(manage.kind);
    } finally {
      setBusy(false);
    }
  };

  const dialog = manage ? (
    <Modal title={`${LOT_MANAGE_TITLES[manage.kind]}: ${manage.itemName}`} onClose={closeManage}>
      <div className="flex flex-col gap-3">
        <Muted>{lotManageHint(manage.kind, manage)}</Muted>
        {manage.kind === 'extend' && (
          <Field label="Добавить времени, мин">
            <Input
              type="number"
              min={1}
              step={1}
              value={values.minutes}
              onChange={(e) => setValues({ ...values, minutes: e.target.value })}
            />
          </Field>
        )}
        {manage.kind === 'award' && (
          <>
            <Field label="Получатель">
              <Select
                value={values.winnerId}
                onChange={(e) => setValues({ ...values, winnerId: e.target.value })}
              >
                <option value="">Выберите игрока…</option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.nickname}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Цена, ДКП (0 — бесплатно)">
              <Input
                type="number"
                min={LOT_MANAGE_LIMITS.price.min}
                max={LOT_MANAGE_LIMITS.price.max}
                step={1}
                value={values.price}
                onChange={(e) => setValues({ ...values, price: e.target.value })}
              />
            </Field>
          </>
        )}
        <Field label="Причина (попадёт в аудит)">
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={REASON_PLACEHOLDERS[manage.kind]}
            maxLength={LOT_MANAGE_LIMITS.comment.max}
          />
        </Field>
        {manage.kind === 'close' && <Muted>Причина попадёт в уведомление в Discord.</Muted>}
        {error && <ErrorText>{error}</ErrorText>}
        <div className="mt-2 flex justify-end gap-2">
          <Button disabled={busy} onClick={closeManage}>
            Отмена
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void confirmManage()}>
            {busy ? 'Выполнение…' : LOT_MANAGE_BUTTONS[manage.kind]}
          </Button>
        </div>
      </div>
    </Modal>
  ) : null;

  return { openManage, busy, dialog };
}
