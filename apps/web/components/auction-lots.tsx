'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  bidFullCost,
  isForeignBidder,
  minBidAmount,
  formatTargetRoles,
  ITEM_TARGET_ROLE_LABELS,
  LOT_STATUS_LABELS,
  type AuctionListRow,
  type AuctionListStatus,
  type AuctionLotRow,
  type BidRow,
  type CombatRole,
  type LotManageResult,
  type LotStatus,
  type LotTimerKind,
} from '@dkp/shared';
import { api } from '../lib/api';
import { useAuctionLot } from '../lib/use-auction-lot';
import { usePagedQuery, useClientPage } from '../lib/pagination';
import { CreateLotDialog } from './create-lot-dialog';
import {
  describeLotHandoff,
  describeLotManage,
  useLotHandoff,
  useLotManage,
  type LotHandoffTarget,
  type LotManageKind,
} from './lot-manage';
import {
  Badge,
  Button,
  Card,
  ErrorText,
  Input,
  LoadError,
  Modal,
  Muted,
  Notice,
  PageAnchor,
  Pagination,
  PanelTabs,
  ItemTooltip,
  SectionTitle,
  Table,
  type TabItem,
} from './ui';

type StatusTab = AuctionListStatus;

const STATUS_TABS: Array<TabItem<StatusTab>> = [
  { key: 'OPEN', label: 'Открытые' },
  // Общая вкладка ожидающих выдачи и завершённых лотов (#388)
  { key: 'CLOSED', label: 'Завершённые' },
  { key: 'CANCELLED', label: 'Отменённые' },
];

const TIMER_KIND_LABELS: Record<LotTimerKind, string> = {
  FIRST_BID: 'Живая раздача',
  OPENING: 'Длинный лот',
};

/** Цвет статуса: действующие и ожидающие выдачи — заметные, прочие — нейтральные. */
function lotStatusTone(status: LotStatus): 'accent' | 'warning' | 'neutral' {
  if (status === 'OPEN') return 'accent';
  if (status === 'PENDING_HANDOFF') return 'warning';
  return 'neutral';
}

/** Кому подтверждаем выдачу: получатель лота в ожидании (null — подтверждать нечего). */
function handoffTargetOf(lot: {
  id: string;
  itemName: string;
  status: LotStatus;
  winner: AuctionListRow['winner'];
}): LotHandoffTarget | null {
  if (lot.status !== 'PENDING_HANDOFF' || !lot.winner) return null;
  return {
    lotId: lot.id,
    itemName: lot.itemName,
    winnerId: lot.winner.memberId,
    winnerName: lot.winner.memberName,
    finalPrice: lot.winner.finalPrice,
  };
}

/** Остаток времени лота: единое серверное время + локальный тик. */
function useCountdown(endsAt: string | null, serverTime: string | null): string | null {
  const [serverNow, setServerNow] = useState<number | null>(null);
  useEffect(() => {
    if (!serverTime) return;
    const snapshotTime = Date.parse(serverTime);
    const receivedAt = performance.now();
    setServerNow(snapshotTime);
    const timer = setInterval(() => {
      setServerNow(snapshotTime + (performance.now() - receivedAt));
    }, 1000);
    return () => clearInterval(timer);
  }, [serverTime]);
  if (!endsAt || !serverTime || serverNow === null) return null;
  const remaining = Date.parse(endsAt) - serverNow;
  if (remaining <= 0) return '00:00';
  const totalSec = Math.ceil(remaining / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
}

function errorMessage(error: unknown, fallback: string): string {
  const body = (error as { body?: { message?: string | string[] } }).body;
  const message = Array.isArray(body?.message) ? body.message[0] : body?.message;
  return message ?? fallback;
}

/**
 * Лоты аукциона (issue #98, план 2.4/6 п. 10): вкладки открытых,
 * завершённых и отменённых лотов; карточка лота со ставками, таймером
 * и формой ставки обновляется в реальном времени (#97). Глава/Админ
 * создаёт здесь лот вне ивента — «хранилище гильдии» (#137) — и в карточке
 * действующего лота начинает торги заново или отменяет лот (#386).
 * «Завершённые» — общая вкладка ожидающих выдачи и завершённых лотов:
 * Глава, Админ и Офицер отмечают факт передачи предмета (#388).
 */
export function AuctionLots({
  viewerMemberId,
  viewerRole,
  canCreateLot = false,
  canDecideLot = false,
  canConfirmHandoff = false,
}: {
  viewerMemberId: string | null;
  viewerRole: CombatRole | null;
  /** Право auctions.create открывает форму лота из хранилища гильдии. */
  canCreateLot?: boolean;
  /** Глава/Админ: «Начать заново» и «Отменить лот» в карточке действующего лота (#386). */
  canDecideLot?: boolean;
  /** Глава/Админ/Офицер: «Отметить выдачу» у лота в ожидании выдачи (#388). */
  canConfirmHandoff?: boolean;
}) {
  const [status, setStatus] = useState<StatusTab>('OPEN');
  const [selected, setSelected] = useState<AuctionListRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [linkedLotError, setLinkedLotError] = useState(false);
  const [linkedLotLoading, setLinkedLotLoading] = useState(false);
  // Вкладка листается на сервере (#389): смена вкладки открывает первую
  // страницу, ответ прежней вкладки не перетирает показанную (замечено в
  // прогоне #388, когда медленные «Открытые» опустошали выбранные «Завершённые»).
  const lots = usePagedQuery<AuctionListRow>({
    url: (page) => `/auctions?status=${status}&limit=${page.limit}&offset=${page.offset}`,
    resetKey: status,
  });
  const { entries: rows, loading, error, reload } = lots;

  useEffect(() => {
    const lotId = new URLSearchParams(window.location.search).get('lot');
    if (!lotId) return;
    let active = true;
    setLinkedLotLoading(true);
    void api<AuctionListRow>(`/auctions/${encodeURIComponent(lotId)}`)
      .then((lot) => {
        if (!active) return;
        setStatus(lot.status === 'PENDING_HANDOFF' ? 'CLOSED' : lot.status);
        setSelected(lot);
      })
      .catch(() => {
        if (active) setLinkedLotError(true);
      })
      .finally(() => {
        if (active) setLinkedLotLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // лот закрылся в realtime — обновляем список фоновой вкладки
  useEffect(() => {
    if (!selected) return;
    if (selected.status !== 'OPEN') return;
    reload();
  }, [selected, reload]);

  // Подтверждение выдачи из карточки списка: после ответа (или отказа —
  // получатель мог смениться) список перечитывается.
  const {
    open: openHandoff,
    busy: handoffBusy,
    dialog: handoffDialog,
  } = useLotHandoff({ onDone: reload, onError: reload });

  return (
    <Card id="auction-lots" focusAnchor>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <SectionTitle>Лоты</SectionTitle>
        {canCreateLot && (
          <Button variant="primary" onClick={() => setCreating(true)}>
            Создать лот
          </Button>
        )}
      </div>

      {linkedLotLoading && <Muted>Открываем лот…</Muted>}
      {linkedLotError && <LoadError message="Не удалось открыть лот по ссылке" />}
      {/* Подвкладки — свой контейнер внутри вкладки «Лоты» (#387); создание
          лота — отдельное действие, а не пункт навигации. */}
      <PanelTabs items={STATUS_TABS} value={status} onChange={setStatus} label="Состояния лотов">
        {() => (
          <>
            {error && <LoadError message="Не удалось загрузить лоты" onRetry={reload} />}
            {loading ? (
              <Muted>Загрузка…</Muted>
            ) : error ? null : rows.length === 0 ? (
              <Muted>
                {status === 'OPEN'
                  ? 'Открытых лотов нет — торги появятся, когда управляющие ивентов создадут лоты.'
                  : status === 'CLOSED'
                    ? 'Завершённых лотов пока нет.'
                    : 'Отменённых лотов пока нет.'}
              </Muted>
            ) : (
              <>
                <ul className="flex flex-col gap-3">
                  {rows.map((row) => (
                    <li key={row.id}>
                      <LotCard
                        row={row}
                        canConfirmHandoff={canConfirmHandoff}
                        handoffBusy={handoffBusy}
                        onOpen={() => setSelected(row)}
                        onHandoff={() => {
                          const target = handoffTargetOf(row);
                          if (target) openHandoff(target);
                        }}
                      />
                    </li>
                  ))}
                </ul>
                <Pagination
                  {...lots.pagination}
                  label="Лоты"
                  hideOnSinglePage
                  anchorId="auction-lots"
                />
              </>
            )}
          </>
        )}
      </PanelTabs>

      {selected && (
        <LotModal
          row={selected}
          viewerMemberId={viewerMemberId}
          viewerRole={viewerRole}
          canDecideLot={canDecideLot}
          canConfirmHandoff={canConfirmHandoff}
          onChanged={reload}
          onClose={() => {
            setSelected(null);
            const url = new URL(window.location.href);
            if (url.searchParams.has('lot')) {
              url.searchParams.delete('lot');
              window.history.replaceState(window.history.state, '', url);
            }
          }}
        />
      )}

      {creating && <CreateLotDialog onClose={() => setCreating(false)} onCreated={reload} />}
      {handoffDialog}
    </Card>
  );
}

function LotCard({
  row,
  canConfirmHandoff = false,
  handoffBusy = false,
  onOpen,
  onHandoff,
}: {
  row: AuctionListRow;
  /** Глава/Админ/Офицер: «Отметить выдачу» у лота в ожидании (#388). */
  canConfirmHandoff?: boolean;
  handoffBusy?: boolean;
  onOpen: () => void;
  onHandoff: () => void;
}) {
  // Завершённый лот приглушён фоном, но остаётся читаемым (#388); ожидающий
  // выдачи — обычная карточка: действие по нему ещё не сделано.
  return (
    <div
      role="group"
      aria-label={`Лот ${row.itemName}`}
      className={`flex flex-wrap items-center justify-between gap-3 rounded border border-line p-3 ${row.status === 'CLOSED' ? 'bg-surface-muted' : ''}`}
    >
      <div className="flex flex-col gap-1">
        <span className="font-medium">
          <ItemTooltip itemId={row.itemId}>{row.itemName}</ItemTooltip>{' '}
          {row.rarity && <Badge tone="neutral">{row.rarity}</Badge>}{' '}
          <Badge tone={lotStatusTone(row.status)}>{LOT_STATUS_LABELS[row.status]}</Badge>
        </span>
        <Muted>
          Кому нужна: {formatTargetRoles(row.targetRoles)}
          {row.timerKind === 'FIRST_BID' && !row.firstBidAt
            ? ' · таймер от первой ставки'
            : row.endsAt
              ? ` · до ${formatTime(row.endsAt)}`
              : ''}
        </Muted>
      </div>
      <div className="flex items-center gap-4">
        <div className="text-right">
          {row.status === 'OPEN' ? (
            row.topBid ? (
              <>
                <div className="tabular-nums">{row.topBid.amount} ДКП</div>
                <Muted>ведёт {row.topBid.memberName}</Muted>
              </>
            ) : (
              <Muted>старт {row.startPrice} ДКП</Muted>
            )
          ) : row.winner ? (
            <>
              <div className="tabular-nums">{row.winner.finalPrice} ДКП</div>
              <Muted>
                {row.status === 'PENDING_HANDOFF' ? 'победитель' : 'получил'}{' '}
                {row.winner.memberName}
              </Muted>
            </>
          ) : (
            <Muted>{row.status === 'CANCELLED' ? 'отменён' : 'без победителя'}</Muted>
          )}
        </div>
        {canConfirmHandoff && row.status === 'PENDING_HANDOFF' && row.winner && (
          <Button disabled={handoffBusy} onClick={onHandoff}>
            Отметить выдачу
          </Button>
        )}
        <Button onClick={onOpen}>Открыть</Button>
      </div>
    </div>
  );
}

function LotModal({
  row,
  viewerMemberId,
  viewerRole: currentViewerRole,
  canDecideLot,
  canConfirmHandoff,
  onChanged,
  onClose,
}: {
  row: AuctionListRow;
  viewerMemberId: string | null;
  viewerRole: CombatRole | null;
  /** Только Глава и Админ управляют исходом торгов. */
  canDecideLot: boolean;
  /** Глава/Админ/Офицер: «Отметить выдачу» у лота в ожидании выдачи (#388). */
  canConfirmHandoff: boolean;
  /** Изменился лот — список перечитывает родитель. */
  onChanged: () => void;
  onClose: () => void;
}) {
  const { state, connection, rejoin } = useAuctionLot(row.id);
  const viewerRole = row.myCombatRole === undefined ? currentViewerRole : row.myCombatRole;
  /** Итог ручного действия до свежего среза сервера: карточка меняется сразу. */
  const [applied, setApplied] = useState<{
    lot: AuctionLotRow;
    bids: BidRow[] | null;
    winner: AuctionListRow['winner'];
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Срез сервера (подтверждение действия, ставка, закрытие) новее локального итога.
  useEffect(() => {
    setApplied(null);
  }, [state]);
  const lot = applied?.lot ?? state?.lot ?? null;
  const bids = applied?.bids ?? state?.bids ?? null;
  // Итог действия заменяет выдачу среза целиком: у действия без победителя
  // (отмена, перезапуск) она пустая, пока не придёт свежий срез.
  const winner = applied ? applied.winner : (state?.winner ?? null);
  const status = lot?.status ?? row.status;
  const countdown = useCountdown(
    lot?.endsAt ?? null,
    status === 'OPEN' ? (state?.serverTime ?? null) : null,
  );

  const {
    openManage,
    busy: managing,
    dialog: manageDialog,
  } = useLotManage({
    onDone: async (kind: LotManageKind, result: LotManageResult) => {
      setNotice(describeLotManage(kind, result));
      // Ответ сервера применяется сразу; срез по подписке подтвердит его следом.
      setApplied({ lot: result.lot, bids: kind === 'restart' ? [] : null, winner: result.winner });
      onChanged();
      rejoin();
    },
    onError: () => {
      // Лот мог закрыться или отмениться раньше запроса — карточка перечитывается.
      onChanged();
      rejoin();
    },
  });
  // Подтверждение передачи предмета — то же окно, что и в списке (#388).
  const {
    open: openHandoff,
    busy: handoffBusy,
    dialog: handoffDialog,
  } = useLotHandoff({
    onDone: (result) => {
      setNotice(describeLotHandoff(result));
      setApplied({ lot: result.lot, bids: null, winner: result.winner });
      onChanged();
      rejoin();
    },
    onError: () => {
      // Победителя могли переназначить или выдать другим оператором раньше запроса.
      onChanged();
      rejoin();
    },
  });
  const startManage = (kind: LotManageKind) =>
    openManage(kind, {
      lotId: row.id,
      itemName: row.itemName,
      lotStatus: status,
      timerKind: row.timerKind,
    });
  const startHandoff = () => {
    // Получатель — из свежего среза лота; строка списка — до его прихода.
    const current = winner ?? row.winner;
    if (status !== 'PENDING_HANDOFF' || !current) return;
    openHandoff({
      lotId: row.id,
      itemName: row.itemName,
      winnerId: current.memberId,
      winnerName: current.memberName,
      finalPrice: current.finalPrice,
    });
  };

  return (
    <Modal title={`Лот: ${row.itemName}`} onClose={onClose} wide>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={lotStatusTone(status)}>{LOT_STATUS_LABELS[status]}</Badge>
          {row.rarity && <Badge tone="neutral">{row.rarity}</Badge>}
          <Badge tone={row.targetRoles.includes('ALL') ? 'neutral' : 'accent'}>
            Кому нужна: {formatTargetRoles(row.targetRoles)}
          </Badge>
          {row.myPreferred && row.discountPct > 0 && (
            <Badge tone="accent">Ваш желаемый предмет — скидка {row.discountPct}%</Badge>
          )}
          {connection.status === 'connecting' && state && <Muted>Переподключение…</Muted>}
        </div>

        {row.property && <p className="break-words">Свойство: {row.property}</p>}

        {notice && <Notice tone="success">{notice}</Notice>}

        {/* Ручные действия — только Главе/Админу и только с действующим лотом (#386);
            остальным роли интерфейс их не показывает, API ответит 403. На узком
            экране подпись занимает строку целиком, кнопки переносятся ниже. */}
        {canDecideLot && status === 'OPEN' && (
          <div className="flex flex-wrap items-center gap-2 rounded border border-line p-3">
            <div className="basis-full sm:basis-auto">
              <Muted>Действия с лотом</Muted>
            </div>
            <Button disabled={managing} onClick={() => void startManage('restart')}>
              Начать заново
            </Button>
            <Button disabled={managing} onClick={() => void startManage('cancel')}>
              Отменить лот
            </Button>
            <Button disabled={managing} onClick={() => void startManage('close')}>
              Завершить досрочно
            </Button>
          </div>
        )}

        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-3">
          <Detail label="Формат" value={TIMER_KIND_LABELS[row.timerKind]} />
          <Detail label="Стартовая цена" value={`${row.startPrice} ДКП`} />
          <Detail label="Шаг ставки" value={`${row.step} ДКП`} />
          <Detail
            label="Наценка «чужим»"
            value={row.markupPct > 0 ? `+${row.markupPct}%` : 'нет'}
          />
          <Detail
            label="Скидка за предмет"
            value={row.discountPct > 0 ? `−${row.discountPct}%` : 'нет'}
          />
          <Detail
            label="Анти-снайп (окно / отсчёт)"
            value={`${row.antiSnipeSec} с / ${row.antiSnipeExtendSec} с`}
          />
          <Detail
            label="Класс предмета"
            value={
              row.targetRoles.includes('ALL')
                ? 'родной всем'
                : viewerRole && row.targetRoles.includes(viewerRole)
                  ? `родной вам (${ITEM_TARGET_ROLE_LABELS[viewerRole]})`
                  : `чужой (наценка +${row.markupPct}%)`
            }
          />
        </dl>

        {status === 'OPEN' ? (
          <>
            <div>
              {row.timerKind === 'FIRST_BID' && (bids === null || bids.length === 0) ? (
                <Muted>
                  Таймер стартует с первой ставки; без ставок лот закроется через{' '}
                  {row.noBidTimeoutSec ? Math.round(row.noBidTimeoutSec / 60) : '—'} мин.
                </Muted>
              ) : countdown ? (
                <div className="text-lg font-medium tabular-nums">До конца торгов: {countdown}</div>
              ) : (
                <Muted>Ожидание таймера…</Muted>
              )}
            </div>
            <CurrentBid
              topBid={bids && bids.length ? bids[bids.length - 1]! : null}
              myMemberId={viewerMemberId}
            />
          </>
        ) : status === 'PENDING_HANDOFF' ? (
          !state && !applied ? (
            <Muted>Загрузка результата…</Muted>
          ) : winner ? (
            <div className="flex flex-col gap-3">
              <div>
                Торги окончены: победитель <strong>{winner.memberName}</strong> за{' '}
                <span className="tabular-nums">{winner.finalPrice} ДКП</span>
                {winner.markupPct > 0 && ` (с наценкой ${winner.markupPct}%)`}
                {winner.discountPct > 0 && ` (со скидкой ${winner.discountPct}%)`}. Ставки
                прекращены, предмет ждёт выдачи.
              </div>
              {/* Отметить факт передачи — Главе/Админу/Офицеру (#388); сервер
                  перепроверяет право и статус сам. */}
              {canConfirmHandoff && (
                <div>
                  <Button disabled={handoffBusy} onClick={startHandoff}>
                    Отметить выдачу
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <Muted>Загрузка результата…</Muted>
          )
        ) : status === 'CLOSED' ? (
          !state && !applied ? (
            <Muted>Загрузка результата…</Muted>
          ) : winner ? (
            <div>
              {winner.handedOffAt ? (
                <>
                  Предмет получил <strong>{winner.memberName}</strong> за{' '}
                  <span className="tabular-nums">{winner.finalPrice} ДКП</span>. Выдача подтверждена
                  {winner.handedOffBy && ` — ${winner.handedOffBy}`}{' '}
                  {formatTime(winner.handedOffAt)}.
                </>
              ) : (
                <>
                  Торги завершены: предмет получил <strong>{winner.memberName}</strong> за{' '}
                  <span className="tabular-nums">{winner.finalPrice} ДКП</span>
                  {winner.markupPct > 0 && ` (с наценкой ${winner.markupPct}%)`}
                  {winner.discountPct > 0 && ` (со скидкой ${winner.discountPct}%)`}.
                </>
              )}
            </div>
          ) : (
            <div>Торги завершены без победителя — предмет остаётся в гильдии.</div>
          )
        ) : (
          <div>
            Лот отменён: ставки не участвуют в торгах, замороженные очки возвращены, списаний нет.
          </div>
        )}

        {status === 'OPEN' && viewerMemberId && (
          <BidForm
            lotId={row.id}
            startPrice={row.startPrice}
            step={row.step}
            markupPct={row.markupPct}
            discountPct={row.myPreferred ? row.discountPct : 0}
            targetRoles={row.targetRoles}
            topAmount={bids && bids.length > 0 ? bids[bids.length - 1]!.amount : null}
            viewerRole={viewerRole}
            onPlaced={onChanged}
          />
        )}
        {status === 'OPEN' && !viewerMemberId && (
          <Muted>Ставки доступны членам гильдии с привязанным профилем.</Muted>
        )}

        <BidHistory bids={bids} status={status} />

        {manageDialog}
        {handoffDialog}
      </div>
    </Modal>
  );
}

/** Ставок на странице истории в карточке лота: окно остаётся компактным. */
const BID_PAGE_SIZE = 10;

/**
 * История ставок в карточке лота — страницей по полному срезу (#389),
 * новые сверху. Лидер, таймер и форма ставки читают тот же срез напрямую:
 * страница меняет только показанную часть истории.
 */
function BidHistory({ bids, status }: { bids: BidRow[] | null; status: LotStatus }) {
  const history = useMemo(() => (bids ? [...bids].reverse() : []), [bids]);
  const page = useClientPage(history, { limit: BID_PAGE_SIZE });
  return (
    <PageAnchor id="bid-history">
      <SectionTitle>История ставок</SectionTitle>
      {bids === null ? (
        <Muted>Загрузка…</Muted>
      ) : history.length === 0 ? (
        // «Будете первым» — только действующему лоту: отменённый ставки не примет
        <Muted>{status === 'OPEN' ? 'Ставок пока нет — будете первым.' : 'Ставок не было.'}</Muted>
      ) : (
        <>
          <Table>
            <thead>
              <tr>
                <Table.Th>Участник</Table.Th>
                <Table.Th>Сумма</Table.Th>
                <Table.Th>Полная стоимость</Table.Th>
                <Table.Th>Время</Table.Th>
              </tr>
            </thead>
            <tbody>
              {page.rows.map((bid) => (
                <tr key={bid.id}>
                  <Table.Td className="font-medium">{bid.memberName}</Table.Td>
                  <Table.Td className="tabular-nums">{bid.amount}</Table.Td>
                  <Table.Td className="tabular-nums">
                    {bid.fullCost}
                    {bid.markupPct > 0 && <Muted> (+{bid.markupPct}%)</Muted>}
                    {bid.discountPct > 0 && <Muted> (−{bid.discountPct}%)</Muted>}
                  </Table.Td>
                  <Table.Td>{new Date(bid.createdAt).toLocaleTimeString('ru-RU')}</Table.Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination
            {...page.pagination}
            label="История ставок"
            hideOnSinglePage
            anchorId="bid-history"
          />
        </>
      )}
    </PageAnchor>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt>
        <Muted>{label}</Muted>
      </dt>
      <dd>{value}</dd>
    </div>
  );
}

function CurrentBid({
  topBid,
  myMemberId,
}: {
  topBid: { amount: number; fullCost: number; memberName: string; memberId: string } | null;
  myMemberId: string | null;
}) {
  if (!topBid) return <Muted>Ставок пока нет — минимальная первая ставка на экране формы.</Muted>;
  return (
    <div>
      Текущая ставка: <span className="tabular-nums">{topBid.amount} ДКП</span> —{' '}
      <strong>{topBid.memberName}</strong>
      {myMemberId === topBid.memberId && ' (вы ведёте)'}
    </div>
  );
}

function BidForm({
  lotId,
  startPrice,
  step,
  markupPct,
  discountPct,
  targetRoles,
  topAmount,
  viewerRole,
  onPlaced,
}: {
  lotId: string;
  startPrice: number;
  step: number;
  markupPct: number;
  /** Скидка за предпочитаемый предмет, если предмет лота — ваш (решение 18). */
  discountPct: number;
  targetRoles: AuctionListRow['targetRoles'];
  /** Ведущая сумма живой ставки — минимум растёт realtime. */
  topAmount: number | null;
  viewerRole: CombatRole | null;
  onPlaced: () => void;
}) {
  const min = minBidAmount({ startPrice, step }, topAmount);
  const [amount, setAmount] = useState(String(min));
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [placed, setPlaced] = useState(false);
  const lastMin = useRef(min);

  // минимальная ставка растёт с перебиванием — подтягиваем поле
  useEffect(() => {
    if (min !== lastMin.current) {
      lastMin.current = min;
      setAmount(String(min));
    }
  }, [min]);

  const foreign = isForeignBidder(targetRoles, viewerRole);
  const parsed = Number(amount);
  const valid = Number.isInteger(parsed) && parsed >= min;
  const fullCost = valid ? bidFullCost(parsed, markupPct, foreign, discountPct) : null;

  const submit = async () => {
    setSubmitting(true);
    setFormError(null);
    setPlaced(false);
    try {
      await api(`/auctions/${lotId}/bids`, {
        method: 'POST',
        body: JSON.stringify({ amount: parsed }),
      });
      setPlaced(true); // подтверждение видно, пока сокет не обновит историю
      onPlaced();
    } catch (error) {
      setFormError(
        (error as { status?: number }).status === 429
          ? 'Слишком много ставок. Повторите попытку через минуту.'
          : errorMessage(error, 'Не удалось сделать ставку'),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded border border-line p-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span>
            <Muted>Ваша ставка (мин. {min} ДКП)</Muted>
          </span>
          <Input
            type="number"
            value={amount}
            min={min}
            onChange={(e) => setAmount(e.target.value)}
            aria-label="Сумма ставки"
            className="w-32"
          />
        </label>
        <Button onClick={() => void submit()} disabled={submitting || !valid}>
          {submitting ? 'Отправка…' : 'Сделать ставку'}
        </Button>
        {fullCost !== null && (
          <Muted>
            Итоговая стоимость
            {foreign && markupPct > 0 ? ` с наценкой ${markupPct}%` : ''}
            {discountPct > 0 ? ` со скидкой ${discountPct}%` : ''}:{' '}
            <span className="tabular-nums">{fullCost} ДКП</span>
          </Muted>
        )}
      </div>
      {formError && <ErrorText>{formError}</ErrorText>}
      {placed && !formError && <Muted>Ставка принята.</Muted>}
    </div>
  );
}
