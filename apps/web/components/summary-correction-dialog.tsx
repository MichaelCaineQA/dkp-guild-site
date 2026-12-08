'use client';
import { useState } from 'react';
import {
  isAcceptedCheckIn,
  summaryActionSchema,
  type EventSummaryRow,
  type SummaryAction,
} from '@dkp/shared';
import { Button, ErrorText, Field, Input, Modal, Notice, Select, Stack } from './ui';
export function SummaryCorrectionDialog({
  row,
  kind,
  onClose,
  onAdd,
}: {
  row: EventSummaryRow;
  kind: SummaryAction['kind'];
  onClose: () => void;
  onAdd: (action: SummaryAction) => string | null;
}) {
  const phases = (['START', 'END'] as const).filter(
    (phase) =>
      isAcceptedCheckIn(phase === 'START' ? row.checkinStart : row.checkinEnd) ===
      (kind === 'REVOKE_CHECKIN'),
  );
  const [phase, setPhase] = useState<'START' | 'END' | 'BOTH'>(phases[0] ?? 'START');
  const [comment, setComment] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const title = {
    CHECKIN: 'Добавить код',
    REVOKE_CHECKIN: 'Снять отметку чек-ина',
    EXCUSE: 'Уважительная причина',
    DKP: 'Корректировка ДКП',
  }[kind];
  return (
    <Modal title={`${title}: ${row.memberName}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const common = { kind, memberId: row.memberId };
          const raw =
            kind === 'CHECKIN' || kind === 'REVOKE_CHECKIN'
              ? { ...common, phase, comment }
              : kind === 'EXCUSE'
                ? { ...common, reason: comment }
                : { ...common, amount: amount.trim() ? Number(amount) : 0, comment };
          const parsed = summaryActionSchema.safeParse(raw);
          if (!parsed.success) {
            setError(
              kind === 'DKP'
                ? 'Укажите ненулевое целое число и обоснование от 3 до 500 символов.'
                : 'Укажите причину или комментарий от 3 до 500 символов.',
            );
            return;
          }
          const failure = onAdd(parsed.data);
          if (failure) setError(failure);
          else onClose();
        }}
      >
        <Stack>
          <Notice>
            Изменение попадёт в черновик. Оно сохранится после нажатия «Подвести итоги».
          </Notice>
          {(kind === 'CHECKIN' || kind === 'REVOKE_CHECKIN') && (
            <Field label="Код">
              <Select value={phase} onChange={(e) => setPhase(e.target.value as typeof phase)}>
                {phases.map((p) => (
                  <option key={p} value={p}>
                    {p === 'START' ? 'Стартовый' : 'Финальный'}
                  </option>
                ))}
                {kind === 'CHECKIN' && phases.length === 2 && (
                  <option value="BOTH">Оба кода</option>
                )}
              </Select>
            </Field>
          )}
          {kind === 'DKP' && (
            <Field label="ДКП">
              <Input
                type="number"
                step="1"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
          )}
          <Field label={kind === 'EXCUSE' ? 'Причина' : 'Обоснование'}>
            <Input
              required
              minLength={3}
              maxLength={500}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </Field>
          {kind === 'EXCUSE' && (
            <Notice>
              Отсутствие оформляется на этот ивент. Уже полученные очки за коды сохраняются.
            </Notice>
          )}
          {error && <ErrorText>{error}</ErrorText>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={onClose}>
              Отмена
            </Button>
            <Button type="submit" variant="primary">
              В черновик
            </Button>
          </div>
        </Stack>
      </form>
    </Modal>
  );
}
