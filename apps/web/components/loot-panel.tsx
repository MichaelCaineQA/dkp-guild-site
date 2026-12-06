'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  createLotSchema,
  formatTargetRoles,
  LOT_STATUS_LABELS,
  type ItemOption,
  type LootDropRow,
  type LotDefaults,
  type LotManageResult,
} from '@dkp/shared';
import { api } from '../lib/api';
import { useClientPage } from '../lib/pagination';
import {
  LotParamsFields,
  lotParamsFromDefaults,
  lotParamsPayload,
  type LotParamsState,
} from './lot-params-fields';
import { describeLotManage, useLotManage, type LotManageKind } from './lot-manage';
import {
  Badge,
  Button,
  Card,
  ErrorText,
  ItemTooltip,
  Modal,
  Muted,
  Notice,
  Pagination,
  SectionTitle,
  Select,
  Table,
} from './ui';

interface LotFormState extends LotParamsState {
  drop: LootDropRow;
  defaults: LotDefaults;
}

function errorMessage(error: unknown, fallback: string): string {
  const body = (error as { body?: { message?: string | string[] } }).body;
  const message = Array.isArray(body?.message) ? body.message[0] : body?.message;
  return message ?? fallback;
}

function formatDuration(lot: NonNullable<LootDropRow['lot']>): string {
  if (lot.durationSec % 86_400 === 0) return `${lot.durationSec / 86_400} дн`;
  if (lot.durationSec % 60 === 0) return `${lot.durationSec / 60} мин`;
  return `${lot.durationSec} сек`;
}

/**
 * «Дроп и лоты» на странице проведения (issue #93, #96 и #386, план 2.4/6):
 * управляющий ивента фиксирует выпавший предмет из справочника, создаёт
 * открытый лот и продлевает его. Глава/Админ останавливают и переигрывают
 * торги: отменяют лот, начинают его заново, досрочно завершают и назначают
 * победителя вручную. Ручные действия требуют причину и видны только тем,
 * кто вправе их выполнить (план 2.6, 6, п. 8). Лоты продолжают торги
 * независимо от статуса ивента (план 2.4), поэтому действия доступны
 * и после его завершения.
 */
export function LootPanel({
  eventId,
  canEdit,
  canManage = false,
  canDecide = false,
}: {
  eventId: string;
  canEdit: boolean;
  /** Управляющий ивента: продление лотов (план 6, п. 8). */
  canManage?: boolean;
  /** Глава/Админ: перезапуск, отмена, досрочное завершение и ручной победитель (#386). */
  canDecide?: boolean;
}) {
  const [drops, setDrops] = useState<LootDropRow[]>([]);
  const [items, setItems] = useState<ItemOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<LotFormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  // Дроп листается по страницам (#389): действия с лотом перечитывают список,
  // и показанная страница сохраняется.
  const page = useClientPage(drops, { resetKey: eventId });

  // Предметы для записи дропа — полный список выбора: страницы справочника
  // его не обрезают (#389).
  const load = useCallback(async () => {
    try {
      const [lootRows, itemRows] = await Promise.all([
        api<LootDropRow[]>(`/events/${eventId}/loot`),
        api<ItemOption[]>('/items/options'),
      ]);
      setDrops(lootRows);
      setItems(itemRows);
      setError(null);
    } catch {
      setError('Не удалось загрузить дроп и лоты');
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Ручное действие выполнено: итог, оповещение балансов и свежий список. */
  const {
    openManage,
    busy: managing,
    dialog: manageDialog,
  } = useLotManage({
    onDone: async (kind: LotManageKind, result: LotManageResult) => {
      setNotice(describeLotManage(kind, result));
      // Списание и возврат меняют журнал ДКП — оповещаем виджеты балансов.
      if (kind === 'close' || kind === 'award') {
        window.dispatchEvent(new Event('dkp:changed'));
      }
      await load();
    },
  });
  /** Пока идёт любое действие с лотом, остальные кнопки действий недоступны. */
  const locked = busy || managing;
  const startManage = (kind: LotManageKind, drop: LootDropRow) => {
    if (!drop.lot) return;
    return openManage(kind, {
      lotId: drop.lot.id,
      itemName: drop.itemName,
      lotStatus: drop.lot.status,
      timerKind: drop.lot.timerKind,
    });
  };

  const recordDrop = async () => {
    if (!selectedItemId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/events/${eventId}/loot/drops`, {
        method: 'POST',
        body: JSON.stringify({ itemId: selectedItemId }),
      });
      setNotice('Дроп зафиксирован');
      await load();
    } catch (err) {
      setError(errorMessage(err, 'Не удалось зафиксировать дроп'));
    } finally {
      setBusy(false);
    }
  };

  const openLotForm = async (drop: LootDropRow) => {
    setFormError(null);
    try {
      const defaults = await api<LotDefaults>(`/events/${eventId}/loot/defaults/${drop.itemId}`);
      setForm({ drop, defaults, ...lotParamsFromDefaults('FIRST_BID', defaults) });
    } catch (err) {
      setError(errorMessage(err, 'Не удалось загрузить параметры лота'));
    }
  };

  const createLot = async () => {
    if (!form) return;
    const parsed = createLotSchema.safeParse(lotParamsPayload(form));
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Проверьте параметры лота');
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await api(`/events/${eventId}/loot/drops/${form.drop.id}/lot`, {
        method: 'POST',
        body: JSON.stringify(parsed.data),
      });
      setForm(null);
      setNotice('Лот создан и открыт для ставок');
      await load();
    } catch (err) {
      setFormError(errorMessage(err, 'Не удалось создать лот'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card id={`event-loot-${eventId}`} focusAnchor>
      <SectionTitle>Дроп и лоты</SectionTitle>
      <Muted>
        Живая раздача запускает таймер торгов от первой ставки и закрывается без ставок по
        тайм-ауту; длинный лот отсчитывается от открытия. Лоты продолжают торги и после завершения
        ивента.
      </Muted>
      {notice && (
        <div className="mt-2">
          <Notice tone="success">{notice}</Notice>
        </div>
      )}
      {error && (
        <div className="mt-2">
          <ErrorText>{error}</ErrorText>
        </div>
      )}

      {canEdit && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Select
            value={selectedItemId}
            onChange={(e) => setSelectedItemId(e.target.value)}
            aria-label="Предмет из справочника"
          >
            <option value="">Выберите предмет…</option>
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.rarity ? ` (${item.rarity})` : ''}
                {item.isArchboss ? ' — Архибосс' : ''}
              </option>
            ))}
          </Select>
          <Button disabled={busy || !selectedItemId} onClick={() => void recordDrop()}>
            Зафиксировать дроп
          </Button>
        </div>
      )}

      <div className="mt-3">
        {loading ? (
          <Muted>Загрузка…</Muted>
        ) : drops.length === 0 ? (
          <Muted>Дроп пока не зафиксирован.</Muted>
        ) : (
          <Table>
            <thead>
              <tr>
                <Table.Th>Предмет</Table.Th>
                <Table.Th>Кому нужна</Table.Th>
                <Table.Th>Лот</Table.Th>
                {(canEdit || canManage || canDecide) && <Table.Th>Действия</Table.Th>}
              </tr>
            </thead>
            <tbody>
              {page.rows.map((drop) => (
                <tr key={drop.id}>
                  <Table.Td className="font-medium">
                    <ItemTooltip itemId={drop.itemId}>{drop.itemName}</ItemTooltip>
                    {drop.rarity && <Muted> · {drop.rarity}</Muted>}
                  </Table.Td>
                  <Table.Td>
                    <Badge tone={drop.targetRoles.includes('ALL') ? 'neutral' : 'accent'}>
                      {formatTargetRoles(drop.targetRoles)}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    {drop.lot ? (
                      <span className="text-sm">
                        <Badge
                          tone={
                            drop.lot.status === 'OPEN'
                              ? 'accent'
                              : drop.lot.status === 'PENDING_HANDOFF'
                                ? 'warning'
                                : 'neutral'
                          }
                        >
                          {LOT_STATUS_LABELS[drop.lot.status]}
                        </Badge>{' '}
                        старт {drop.lot.startPrice} · шаг {drop.lot.step} ·{' '}
                        {drop.lot.timerKind === 'FIRST_BID'
                          ? `живая раздача ${formatDuration(drop.lot)}`
                          : `длинный лот ${formatDuration(drop.lot)}`}
                        {drop.lot.endsAt &&
                          ` · до ${new Date(drop.lot.endsAt).toLocaleString('ru-RU')}`}
                      </span>
                    ) : (
                      <Muted>Лот не создан</Muted>
                    )}
                  </Table.Td>
                  {(canEdit || canManage || canDecide) && (
                    <Table.Td>
                      <div className="flex flex-wrap gap-2">
                        {!drop.lot && canEdit && (
                          <Button disabled={busy} onClick={() => void openLotForm(drop)}>
                            Создать лот
                          </Button>
                        )}
                        {drop.lot?.status === 'OPEN' && canManage && (
                          <Button disabled={locked} onClick={() => startManage('extend', drop)}>
                            Продлить…
                          </Button>
                        )}
                        {drop.lot?.status === 'OPEN' && canDecide && (
                          <>
                            <Button disabled={locked} onClick={() => startManage('restart', drop)}>
                              Начать заново…
                            </Button>
                            <Button disabled={locked} onClick={() => startManage('cancel', drop)}>
                              Отменить…
                            </Button>
                            <Button disabled={locked} onClick={() => startManage('close', drop)}>
                              Завершить досрочно…
                            </Button>
                          </>
                        )}
                        {drop.lot && drop.lot.status !== 'CANCELLED' && canDecide && (
                          <Button disabled={locked} onClick={() => startManage('award', drop)}>
                            Назначить победителя…
                          </Button>
                        )}
                        {drop.lot?.status === 'CANCELLED' && <Muted>Только просмотр</Muted>}
                      </div>
                    </Table.Td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <Pagination
          {...page.pagination}
          label="Дроп и лоты"
          hideOnSinglePage
          anchorId={`event-loot-${eventId}`}
        />
      </div>

      {form && (
        <Modal
          title={`Новый лот: ${form.drop.itemName}`}
          onClose={() => !busy && setForm(null)}
          wide
        >
          <div className="flex flex-col gap-3">
            <LotParamsFields
              state={form}
              defaults={form.defaults}
              onChange={(next) => setForm({ ...form, ...next })}
            />
            {formError && <ErrorText>{formError}</ErrorText>}
            <div className="mt-2 flex justify-end gap-2">
              <Button disabled={busy} onClick={() => setForm(null)}>
                Отмена
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => void createLot()}>
                {busy ? 'Создание…' : 'Создать лот'}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {manageDialog}
    </Card>
  );
}
