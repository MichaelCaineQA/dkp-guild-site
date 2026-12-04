'use client';

import { useEffect, useState } from 'react';
import { DKP_ENTRY_TYPES, type DkpBalanceRow, type DkpEntryRow } from '@dkp/shared';
import { useSession } from '../../components/session-context';
import { api } from '../../lib/api';
import { pageParams, usePagedQuery } from '../../lib/pagination';
import {
  Badge,
  Button,
  Card,
  Field,
  LoadError,
  Muted,
  Page,
  PageHeader,
  Pagination,
  SectionTitle,
  Select,
  Table,
} from '../../components/ui';

interface MemberRow {
  id: string;
  nickname: string;
}

const TYPE_LABELS: Record<string, string> = {
  CHECKIN_EARN: 'чек-ин',
  RAID_LEAD_BONUS: 'За ведение рейда',
  WEEKLY_DECAY: 'Еженедельное сгорание',
  MANUAL_EARN: 'ручное',
  AUCTION_SPEND: 'аукцион',
  ADJUSTMENT: 'корректировка',
};

/** Фильтры из адреса: /dkp?memberId=<id>&type=<тип> — ссылка из профиля. */
function initialFilters(): { memberId: string; type: string } {
  if (typeof window === 'undefined') return { memberId: '', type: '' };
  const params = new URLSearchParams(window.location.search);
  const type = params.get('type') ?? '';
  return {
    memberId: params.get('memberId') ?? '',
    type: DKP_ENTRY_TYPES.includes(type as (typeof DKP_ENTRY_TYPES)[number]) ? type : '',
  };
}

/** Выбранные фильтры остаются в адресе — ссылку на журнал игрока можно открыть напрямую. */
function syncUrl(memberId: string, type: string) {
  const params = new URLSearchParams();
  if (memberId) params.set('memberId', memberId);
  if (type) params.set('type', type);
  const search = params.toString();
  window.history.replaceState(null, '', `/dkp${search ? `?${search}` : ''}`);
}

/**
 * «ДКП-журнал» (issue #12, план 2.2): публичная прозрачность — операции
 * и балансы видны всем членам гильдии (решение №4). Любая цифра баланса
 * раскрывается до цепочки операций фильтром по игроку.
 */
export default function DkpPage() {
  const { user, loading: sessionLoading } = useSession();
  const authorized = !!user && (!!user.memberId || !!user.isAdmin);
  const [initial] = useState(initialFilters);
  const [balances, setBalances] = useState<DkpBalanceRow[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [referenceFailed, setReferenceFailed] = useState(false);
  const [referenceTick, setReferenceTick] = useState(0);
  const [memberFilter, setMemberFilter] = useState(initial.memberId);
  const [typeFilter, setTypeFilter] = useState(initial.type);

  // Балансы и состав для фильтра не зависят от страницы и фильтров журнала.
  useEffect(() => {
    if (sessionLoading || !authorized) return;
    let active = true;
    setReferenceFailed(false);
    void Promise.all([api<DkpBalanceRow[]>('/dkp/balances'), api<MemberRow[]>('/members')])
      .then(([balancesData, membersData]) => {
        if (!active) return;
        setBalances(balancesData);
        setMembers(membersData);
      })
      .catch(() => {
        if (active) setReferenceFailed(true);
      });
    return () => {
      active = false;
    };
  }, [sessionLoading, authorized, referenceTick]);

  // Игрок из адреса может уже не числиться в составе — фильтр по нему снимается.
  useEffect(() => {
    if (!members.length || !memberFilter) return;
    if (members.some((member) => member.id === memberFilter)) return;
    setMemberFilter('');
    syncUrl('', typeFilter);
  }, [members, memberFilter, typeFilter]);

  // Страницы журнала (#389): смена фильтра открывает первую, повтор
  // перезагружает ту же страницу.
  const entries = usePagedQuery<DkpEntryRow>({
    url: (page) =>
      authorized
        ? `/dkp/entries?${pageParams(page, {
            memberId: memberFilter || null,
            type: typeFilter || null,
          })}`
        : null,
    limit: 50,
    resetKey: `${memberFilter}|${typeFilter}`,
  });

  function changeFilters(memberId: string, type: string) {
    setMemberFilter(memberId);
    setTypeFilter(type);
    syncUrl(memberId, type);
  }

  if (sessionLoading) {
    return <Page>Загрузка…</Page>;
  }

  if (!user) {
    return (
      <Page>
        <PageHeader title="ДКП-журнал" subtitle="Раздел доступен членам гильдии после входа." />
      </Page>
    );
  }

  if (!user.memberId && !user.isAdmin) {
    return (
      <Page>
        <PageHeader
          title="ДКП-журнал"
          subtitle="Ваш аккаунт ещё не привязан к члену гильдии — отправьте заявку на привязку ника."
        />
      </Page>
    );
  }

  const myBalance = balances.find((b) => b.memberId === user.memberId);

  return (
    <Page width="wide">
      <PageHeader
        title="ДКП-журнал"
        subtitle="Баланс — сумма всех операций; «исправление» не переписывает журнал, а добавляет корректировку."
      />
      {referenceFailed && (
        <LoadError
          message="Не удалось загрузить балансы гильдии"
          onRetry={() => setReferenceTick((tick) => tick + 1)}
        />
      )}

      <Card className="mb-4">
        <SectionTitle>Балансы гильдии</SectionTitle>
        {myBalance && (
          <p className="mb-2 text-sm">
            Ваш баланс: <span className="font-semibold">{myBalance.balance}</span> ДКП
          </p>
        )}
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-4">
          {balances.map((row) => (
            <button
              key={row.memberId}
              type="button"
              onClick={() => changeFilters(row.memberId, typeFilter)}
              className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-1.5 text-sm hover:bg-surface-muted"
              title="Показать операции игрока"
            >
              <span>{row.memberName}</span>
              <span
                className={`tabular-nums font-semibold ${row.balance < 0 ? 'text-danger' : 'text-success'}`}
              >
                {row.balance}
              </span>
            </button>
          ))}
        </div>
      </Card>

      <Card id="dkp-entries" focusAnchor>
        <SectionTitle>Операции</SectionTitle>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <Field label="Игрок:">
            <Select
              value={memberFilter}
              onChange={(e) => changeFilters(e.target.value, typeFilter)}
            >
              <option value="">все</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nickname}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Тип:">
            <Select
              value={typeFilter}
              onChange={(e) => changeFilters(memberFilter, e.target.value)}
            >
              <option value="">все</option>
              {DKP_ENTRY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          </Field>
          {(memberFilter || typeFilter) && (
            <Button onClick={() => changeFilters('', '')}>Сбросить</Button>
          )}
        </div>

        {entries.error ? (
          <LoadError message="Не удалось загрузить журнал" onRetry={entries.reload} />
        ) : entries.loading ? (
          <p role="status">Загрузка журнала…</p>
        ) : (
          <>
            <Table>
              <thead>
                <tr>
                  <Table.Th>Когда</Table.Th>
                  <Table.Th>Кто</Table.Th>
                  <Table.Th>Тип</Table.Th>
                  <Table.Th>Сумма</Table.Th>
                  <Table.Th>Комментарий</Table.Th>
                </tr>
              </thead>
              <tbody>
                {entries.entries.map((row) => (
                  <tr key={row.id}>
                    <Table.Td className="whitespace-nowrap">
                      {new Date(row.createdAt).toLocaleString('ru-RU', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </Table.Td>
                    <Table.Td className="font-medium">
                      <a
                        className="text-accent hover:underline"
                        href={`/profiles/${encodeURIComponent(row.memberId)}`}
                      >
                        {row.memberName}
                      </a>
                    </Table.Td>
                    <Table.Td>
                      <Badge tone={row.type === 'ADJUSTMENT' ? 'warning' : 'neutral'}>
                        {TYPE_LABELS[row.type] ?? row.type}
                      </Badge>
                    </Table.Td>
                    <Table.Td
                      className={`tabular-nums font-semibold ${row.amount < 0 ? 'text-danger' : 'text-success'}`}
                    >
                      {row.amount > 0 ? `+${row.amount}` : row.amount}
                    </Table.Td>
                    <Table.Td>{row.comment ?? <Muted>—</Muted>}</Table.Td>
                  </tr>
                ))}
                {entries.entries.length === 0 && (
                  <tr>
                    <Table.Td colSpan={5}>
                      <Muted>Операций не найдено</Muted>
                    </Table.Td>
                  </tr>
                )}
              </tbody>
            </Table>
            <Pagination {...entries.pagination} label="Операции ДКП" anchorId="dkp-entries" />
          </>
        )}
      </Card>
    </Page>
  );
}
