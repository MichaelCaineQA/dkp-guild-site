'use client';
import { GearScoreStale } from '../../components/ui/gear-score-stale';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  COMBAT_ROLES,
  COMBAT_ROLE_LABELS,
  RANKS,
  RANK_LABELS,
  can,
  canMoveOrgMember,
  canUnassignOrgMember,
  WEAPONS,
  WEAPON_LABELS,
  formatWeapons,
  type Weapon,
  type CombatRole,
  type Rank,
} from '@dkp/shared';
import { useSession } from '../../components/session-context';
import { api } from '../../lib/api';
import { useClientPage } from '../../lib/pagination';
import { createRequestId } from '../../lib/request-id';
import {
  Badge,
  RosterTabs,
  Button,
  Card,
  ErrorText,
  Field,
  Input,
  Modal,
  Muted,
  Notice,
  Page,
  PageHeader,
  Pagination,
  Select,
  Table,
} from '../../components/ui';

import { Avatar } from '../../components/avatar';
import { TransferMemberModal } from '../../components/roster-groups';
interface RosterRow {
  avatar?: string | null;
  avatarColor?: string | null;
  weapons: Weapon[];
  id: string;
  nickname: string;
  rank: Rank;
  combatRole: CombatRole | null;
  discord: string | null;
}
type OrgGroup = {
  id: string;
  name: string;
  leaderId: string | null;
  packs: { id: string; name: string; kpId: string; leaderId: string | null }[];
};
type OrgMember = {
  id: string;
  gearScore?: number | null;
  gearScoreStale?: boolean;
  kp?: { id: string; name: string } | null;
  pack: { id: string; name: string; kp: { id: string; name: string } } | null;
};

function memberKp(member: OrgMember | undefined) {
  return member?.kp ?? member?.pack?.kp;
}

/** «Состав гильдии» (issue #6): таблица с фильтрами, доступна всем членам. */
export default function RosterPage() {
  const { user, loading: sessionLoading } = useSession();
  const [rows, setRows] = useState<RosterRow[]>([]);
  const [groups, setGroups] = useState<OrgGroup[]>([]);
  const [orgMembers, setOrgMembers] = useState<OrgMember[]>([]);
  const [kpFilter, setKpFilter] = useState('');
  const [packFilter, setPackFilter] = useState('');
  const [transfer, setTransfer] = useState<{ row: RosterRow; unassign: boolean } | null>(null);
  const [draggedMember, setDraggedMember] = useState<RosterRow | null>(null);
  const [moving, setMoving] = useState(false);
  const [orgRevision, setOrgRevision] = useState(0);
  const [rankFilter, setRankFilter] = useState<Rank | ''>('');
  const [roleFilter, setRoleFilter] = useState<CombatRole | ''>('');
  const [weaponFilter, setWeaponFilter] = useState<Weapon | ''>('');
  const [availableNow, setAvailableNow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<RosterRow | null>(null);
  // Сортировка столбцов + пагинация (ревью владельца, п.9)
  const [sortKey, setSortKey] = useState<keyof RosterRow | 'kp' | 'pack' | null>(null);
  const [sortAsc, setSortAsc] = useState(true);

  const RANK_ORDER_UI: Record<string, number> = {
    GUILD_LEADER: 3,
    ADMIN: 2,
    OFFICER: 1,
    MEMBER: 0,
  };

  const sortedRows = useMemo(() => {
    const filtered = rows.filter((row) => {
      const member = orgMembers.find((item) => item.id === row.id);
      return (
        (!kpFilter || memberKp(member)?.id === kpFilter) &&
        (!packFilter || member?.pack?.id === packFilter)
      );
    });
    if (!sortKey) {
      return filtered;
    }
    return [...filtered].sort((a, b) => {
      const av =
        sortKey === 'kp'
          ? (memberKp(orgMembers.find((item) => item.id === a.id))?.name ?? '')
          : sortKey === 'pack'
            ? (orgMembers.find((item) => item.id === a.id)?.pack?.name ?? '')
            : sortKey === 'weapons'
              ? formatWeapons(a.weapons ?? [])
              : sortKey === 'rank'
                ? (RANK_ORDER_UI[a.rank] ?? 0)
                : (a[sortKey] ?? '');
      const bv =
        sortKey === 'kp'
          ? (memberKp(orgMembers.find((item) => item.id === b.id))?.name ?? '')
          : sortKey === 'pack'
            ? (orgMembers.find((item) => item.id === b.id)?.pack?.name ?? '')
            : sortKey === 'weapons'
              ? formatWeapons(b.weapons ?? [])
              : sortKey === 'rank'
                ? (RANK_ORDER_UI[b.rank] ?? 0)
                : (b[sortKey] ?? '');
      const cmp = String(av).localeCompare(String(bv), 'ru');
      return sortAsc ? cmp : -cmp;
    });
  }, [rows, sortKey, sortAsc, orgMembers, kpFilter, packFilter]);

  // Страницы — по отфильтрованному и отсортированному списку; смена любого
  // фильтра или сортировки открывает первую (#389).
  const page = useClientPage(sortedRows, {
    resetKey: [
      kpFilter,
      packFilter,
      rankFilter,
      roleFilter,
      weaponFilter,
      availableNow,
      sortKey ?? '',
      sortAsc,
    ].join('|'),
  });

  function toggleSort(key: keyof RosterRow | 'kp' | 'pack') {
    if (sortKey === key) {
      setSortAsc((v) => !v);
    } else {
      setSortKey(key);
      setSortAsc(true);
    }
  }

  function sortIndicator(key: keyof RosterRow | 'kp' | 'pack') {
    if (sortKey !== key) {
      return '↕';
    }
    return sortAsc ? '↑' : '↓';
  }

  const loadRoster = useCallback(async () => {
    const params = new URLSearchParams();
    if (weaponFilter) params.set('weapon', weaponFilter);
    if (availableNow) params.set('availableNow', 'true');
    if (rankFilter) {
      params.set('rank', rankFilter);
    }
    if (roleFilter) {
      params.set('combatRole', roleFilter);
    }
    try {
      setRows(await api<RosterRow[]>(`/members?${params.toString()}`));
      setError(null);
    } catch (err) {
      setError(err instanceof Error && 'status' in err ? 'Не удалось загрузить состав' : 'Ошибка');
    }
  }, [rankFilter, roleFilter, weaponFilter, availableNow]);

  useEffect(() => {
    if (!sessionLoading && (user?.memberId || user?.isAdmin)) {
      void loadRoster();
    }
  }, [sessionLoading, user, loadRoster]);

  useEffect(() => {
    if (sessionLoading || (!user?.memberId && !user?.isAdmin)) return;
    let active = true;
    void api<{ groups: OrgGroup[]; members: OrgMember[] }>('/org/roster')
      .then((data) => {
        if (active && Array.isArray(data.groups) && Array.isArray(data.members)) {
          setGroups(data.groups);
          setOrgMembers(data.members);
        }
      })
      .catch(() => {
        if (active) setError('Не удалось загрузить КП и паки');
      });
    return () => {
      active = false;
    };
  }, [sessionLoading, user, orgRevision]);

  const canManage = useMemo(
    () =>
      user &&
      can({ rank: user.rank, isAdmin: user.isAdmin, memberId: user.memberId }, 'members.manage'),
    [user],
  );

  // Начисление ДКП вне ивента — Глава и Админ (план 2.2, решение 22).
  const canGrantDkp = useMemo(
    () =>
      !!user &&
      can({ rank: user.rank, isAdmin: user.isAdmin, memberId: user.memberId }, 'dkp.grant'),
    [user],
  );

  if (sessionLoading) {
    return <Page>Загрузка…</Page>;
  }

  if (!user) {
    return (
      <Page>
        <PageHeader title="Состав гильдии" />
        <Notice>Раздел доступен членам гильдии после входа.</Notice>
      </Page>
    );
  }

  if (!user.memberId && !user.isAdmin) {
    return (
      <Page>
        <PageHeader title="Состав гильдии" />
        <Notice>
          Ваш аккаунт ещё не привязан к члену гильдии. Отправьте{' '}
          <a className="text-accent hover:underline" href="/link">
            заявку на привязку ника
          </a>
          .
        </Notice>
      </Page>
    );
  }

  function transferGroups(memberId: string) {
    const member = orgMembers.find((item) => item.id === memberId);
    if (!user || !member) return [];
    const source = { kpId: memberKp(member)?.id ?? null, packId: member.pack?.id ?? null };
    return groups.filter((group) => canMoveOrgMember(user, group, source));
  }

  function canUnassignMember(member: OrgMember | undefined) {
    const kpId = memberKp(member)?.id;
    const sourceKp = groups.find((group) => group.id === kpId);
    return !!user && !!sourceKp && canUnassignOrgMember(user, sourceKp);
  }

  async function dropMember(body: { kpId: string } | { packId: string }) {
    if (!draggedMember || moving) return;
    const memberId = draggedMember.id;
    setDraggedMember(null);
    setMoving(true);
    setError(null);
    try {
      await api(`/org/members/${encodeURIComponent(memberId)}/transfer`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setOrgRevision((revision) => revision + 1);
    } catch {
      setError('Не удалось переместить участника');
    } finally {
      setMoving(false);
    }
  }

  const draggedOrgMember = orgMembers.find((item) => item.id === draggedMember?.id);
  const transferMember = orgMembers.find((item) => item.id === transfer?.row.id);
  const showActions =
    canManage ||
    can(user, 'org.move_member') ||
    groups.some((group) => group.leaderId === user.memberId);

  return (
    <Page width="wide">
      <PageHeader
        title="Состав гильдии"
        subtitle="Все члены гильдии: ранги, роли в бою, привязка Discord"
      />

      <RosterTabs
        requests={!!user && can(user, 'link_requests.review')}
        blocked={!!canManage}
        current="members"
      />
      <details open className="mb-4">
        <summary>Фильтры · Всего: {sortedRows.length}</summary>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <Field label="КП:">
            <Select
              value={kpFilter}
              onChange={(e) => {
                setKpFilter(e.target.value);
                setPackFilter('');
              }}
            >
              <option value="">все КП</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Пак:">
            <Select
              value={packFilter}
              onChange={(e) => {
                setPackFilter(e.target.value);
              }}
            >
              <option value="">все паки</option>
              {groups
                .filter((group) => !kpFilter || group.id === kpFilter)
                .flatMap((group) => group.packs)
                .map((pack) => (
                  <option key={pack.id} value={pack.id}>
                    {pack.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Ранг:">
            <Select
              value={rankFilter}
              onChange={(e) => {
                setRankFilter(e.target.value as Rank | '');
              }}
            >
              <option value="">все ранги</option>
              {RANKS.map((rank) => (
                <option key={rank} value={rank}>
                  {RANK_LABELS[rank]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Роль:">
            <Select
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value as CombatRole | '');
              }}
            >
              <option value="">все роли</option>
              {COMBAT_ROLES.map((role) => (
                <option key={role} value={role}>
                  {COMBAT_ROLE_LABELS[role]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Оружие:">
            <Select
              value={weaponFilter}
              onChange={(event) => {
                setWeaponFilter(event.target.value as Weapon | '');
              }}
            >
              <option value="">все оружия</option>
              {WEAPONS.map((weapon) => (
                <option key={weapon} value={weapon}>
                  {WEAPON_LABELS[weapon]}
                </option>
              ))}
            </Select>
          </Field>
          <label>
            <input
              type="checkbox"
              checked={availableNow}
              onChange={(event) => {
                setAvailableNow(event.target.checked);
              }}
            />{' '}
            Свободен сейчас
          </label>
          <Muted>Всего: {sortedRows.length}</Muted>
        </div>
      </details>

      {error && <ErrorText>{error}</ErrorText>}

      <Card className="p-0" id="roster-members" focusAnchor>
        <Table className="p-5">
          <thead>
            <tr>
              <Table.Th
                className="cursor-pointer select-none"
                onClick={() => toggleSort('nickname')}
              >
                Ник {sortIndicator('nickname')}
              </Table.Th>
              <Table.Th className="cursor-pointer select-none" onClick={() => toggleSort('rank')}>
                Ранг {sortIndicator('rank')}
              </Table.Th>
              <Table.Th
                className="cursor-pointer select-none"
                onClick={() => toggleSort('combatRole')}
              >
                Роль {sortIndicator('combatRole')}
              </Table.Th>
              <Table.Th
                className="cursor-pointer select-none"
                onClick={() => toggleSort('weapons')}
              >
                Класс (оружия) {sortIndicator('weapons')}
              </Table.Th>
              <Table.Th
                className="cursor-pointer select-none"
                onClick={() => toggleSort('discord')}
              >
                Discord {sortIndicator('discord')}
              </Table.Th>
              <Table.Th className="cursor-pointer select-none" onClick={() => toggleSort('kp')}>
                КП {sortIndicator('kp')}
              </Table.Th>
              <Table.Th className="cursor-pointer select-none" onClick={() => toggleSort('pack')}>
                Пак {sortIndicator('pack')}
              </Table.Th>
              {(user.isAdmin || user.rank === 'GUILD_LEADER' || user.rank === 'ADMIN') && (
                <Table.Th>GS</Table.Th>
              )}
              {showActions && <Table.Th>Действия</Table.Th>}
            </tr>
          </thead>
          <tbody>
            {page.rows.map((row) => {
              const orgMember = orgMembers.find((item) => item.id === row.id);
              const canTransfer = transferGroups(row.id).length > 0 || canUnassignMember(orgMember);
              return (
                <Table.Row
                  key={row.id}
                  onClick={() => setSelected(row)}
                  draggable={canTransfer && !moving}
                  onDragStart={(event) => {
                    if (!canTransfer || moving) {
                      event.preventDefault();
                      return;
                    }
                    event.dataTransfer.setData('text/plain', row.nickname);
                    event.dataTransfer.effectAllowed = 'move';
                    setDraggedMember(row);
                  }}
                  onDragEnd={() => setDraggedMember(null)}
                >
                  <Table.Td>
                    <span className="flex items-center gap-3">
                      <Avatar
                        avatar={row.avatar}
                        avatarColor={row.avatarColor}
                        nickname={row.nickname}
                      />
                      <a
                        className="font-semibold text-primary hover:text-accent"
                        href={`/profiles/${encodeURIComponent(row.id)}`}
                        draggable={false}
                        onClick={(event) => event.stopPropagation()}
                      >
                        {row.nickname}
                        <GearScoreStale
                          stale={orgMembers.find((item) => item.id === row.id)?.gearScoreStale}
                        />
                      </a>
                    </span>
                  </Table.Td>
                  <Table.Td>{RANK_LABELS[row.rank]}</Table.Td>
                  <Table.Td>
                    {row.combatRole ? (
                      <Badge tone="accent">{COMBAT_ROLE_LABELS[row.combatRole]}</Badge>
                    ) : (
                      <Muted>—</Muted>
                    )}
                  </Table.Td>
                  <Table.Td>{formatWeapons(row.weapons ?? [])}</Table.Td>
                  <Table.Td>{row.discord ?? <Muted>—</Muted>}</Table.Td>
                  <Table.Td>{memberKp(orgMember)?.name ?? '—'}</Table.Td>
                  <Table.Td>
                    {orgMembers.find((item) => item.id === row.id)?.pack?.name ?? '—'}
                  </Table.Td>
                  {(user.isAdmin || user.rank === 'GUILD_LEADER' || user.rank === 'ADMIN') && (
                    <Table.Td>
                      {orgMembers.find((item) => item.id === row.id)?.gearScore ?? '—'}
                    </Table.Td>
                  )}
                  {showActions && (
                    <Table.Td>
                      {/* Строка таблицы не получает фокус — клик по ней работает только мышью.
                        Кнопка открывает то же окно участника с клавиатуры (#299). На компьютере
                        кнопки в столбик — столбец остаётся узким и не теснит соседние; на
                        телефоне они высокие (44 px) и идут в строку, чтобы не тянуть строку. */}
                      <div className="flex flex-nowrap gap-2 md:flex-col md:items-start md:gap-0.5">
                        {canManage && (
                          <Button
                            aria-label={`Изменить участника ${row.nickname}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              setSelected(row);
                            }}
                          >
                            Изменить
                          </Button>
                        )}
                        {canTransfer && (
                          <Button
                            disabled={moving}
                            aria-label={`Переместить участника ${row.nickname}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              setTransfer({ row, unassign: false });
                            }}
                          >
                            Переместить
                          </Button>
                        )}
                      </div>
                    </Table.Td>
                  )}
                </Table.Row>
              );
            })}
            {sortedRows.length === 0 && (
              <tr>
                <Table.Td colSpan={5}>
                  <Muted>Никого не найдено</Muted>
                </Table.Td>
              </tr>
            )}
          </tbody>
        </Table>
        {sortedRows.length > page.limit && (
          <div className="border-t border-line px-3 pb-3">
            <Pagination {...page.pagination} label="Состав гильдии" anchorId="roster-members" />
          </div>
        )}
      </Card>

      {draggedMember && (
        <Card className="fixed inset-x-4 bottom-4 z-40 mx-auto max-h-[40vh] max-w-4xl space-y-3 overflow-auto">
          <p>Куда переместить {draggedMember.nickname}</p>
          {canUnassignMember(draggedOrgMember) && (
            <Button
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                setTransfer({ row: draggedMember, unassign: true });
                setDraggedMember(null);
              }}
            >
              Без КП и пака
            </Button>
          )}
          {transferGroups(draggedMember.id).map((group) => (
            <div key={group.id} className="flex flex-wrap gap-2">
              <Button
                disabled={!draggedOrgMember?.pack && memberKp(draggedOrgMember)?.id === group.id}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  if (draggedOrgMember?.pack || memberKp(draggedOrgMember)?.id !== group.id)
                    void dropMember({ kpId: group.id });
                }}
              >
                {group.name} · Без пака
              </Button>
              {group.packs.map((pack) => (
                <Button
                  key={pack.id}
                  disabled={draggedOrgMember?.pack?.id === pack.id}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (draggedOrgMember?.pack?.id !== pack.id)
                      void dropMember({ packId: pack.id });
                  }}
                >
                  {group.name} · {pack.name}
                </Button>
              ))}
            </div>
          ))}
        </Card>
      )}

      {transfer && (
        <TransferMemberModal
          memberId={transfer.row.id}
          memberName={transfer.row.nickname}
          groups={transferGroups(transfer.row.id)}
          currentKpId={memberKp(transferMember)?.id}
          currentPackId={transferMember?.pack?.id}
          canUnassign={canUnassignMember(transferMember)}
          startUnassigned={transfer.unassign}
          onClose={() => setTransfer(null)}
          onTransferred={() => {
            setTransfer(null);
            setOrgRevision((revision) => revision + 1);
          }}
        />
      )}

      {selected && (
        <MemberDialog
          // Форма пересоздаётся на каждого участника: поля и сообщение не переходят на другого.
          key={selected.id}
          row={selected}
          canAssignLeader={!!user?.isAdmin}
          canGrantDkp={canGrantDkp}
          canBlock={!!canManage && (selected.rank === 'MEMBER' || selected.rank === 'OFFICER')}
          canChangeRank={
            !!user &&
            can(
              { rank: user.rank, isAdmin: user.isAdmin, memberId: user.memberId },
              'members.change_rank',
            )
          }
          onClose={() => setSelected(null)}
          onChanged={() => {
            setSelected(null);
            void loadRoster();
          }}
        />
      )}
    </Page>
  );
}

/**
 * Окно члена состава (клик по строке): блокировка, смена ранга и начисление ДКП.
 * Секции — по правам смотрящего. Открывается поверх списка, а не под ним:
 * страница показывает 20 строк, и форма под ними оказывалась за краем экрана (#295).
 */
function MemberDialog({
  row,
  canAssignLeader,
  canGrantDkp,
  canBlock,
  canChangeRank,
  onClose,
  onChanged,
}: {
  row: RosterRow;
  canAssignLeader: boolean;
  canGrantDkp: boolean;
  canBlock: boolean;
  canChangeRank: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [newRank, setNewRank] = useState<Rank>(row.rank);
  const [comment, setComment] = useState('');
  const [blockComment, setBlockComment] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [grantAmount, setGrantAmount] = useState('');
  const [grantComment, setGrantComment] = useState('');
  const [grantAttempt, setGrantAttempt] = useState<{
    requestId: string;
    memberId: string;
    amount: number;
    comment: string;
  } | null>(null);
  const grantStorageKey = `dkp-grant:${row.id}`;
  const messageRef = useRef<HTMLParagraphElement>(null);
  // Окно может прокручиваться — сообщение об итоге не должно остаться за краем.
  useEffect(() => {
    messageRef.current?.scrollIntoView({ block: 'nearest' });
  }, [message]);
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(grantStorageKey);
      if (!saved) return;
      const parsed = JSON.parse(saved) as {
        requestId: string;
        memberId: string;
        amount: number;
        comment: string;
      };
      if (
        parsed.memberId === row.id &&
        parsed.requestId &&
        Number.isInteger(parsed.amount) &&
        typeof parsed.comment === 'string'
      ) {
        setGrantAttempt(parsed);
        setGrantAmount(String(parsed.amount));
        setGrantComment(parsed.comment);
      }
    } catch {
      /* недоступное хранилище не мешает ручному повтору */
    }
  }, [grantStorageKey, row.id]);

  const grant = async () => {
    if (busy) return;
    const input = grantAttempt ?? {
      requestId: createRequestId(),
      memberId: row.id,
      amount: Number(grantAmount),
      comment: grantComment.trim(),
    };
    setGrantAttempt(input);
    try {
      sessionStorage.setItem(grantStorageKey, JSON.stringify(input));
    } catch {
      /* повторы защищены, пока открыта форма */
    }
    setBusy(true);
    setMessage(null);
    try {
      await api('/dkp/admin-grants', { method: 'POST', body: JSON.stringify(input) });
      setGrantAttempt(null);
      try {
        sessionStorage.removeItem(grantStorageKey);
      } catch {
        /* хранилище недоступно */
      }
      onChanged();
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (
        !grantAttempt &&
        status &&
        status >= 400 &&
        status < 500 &&
        status !== 408 &&
        status !== 429
      ) {
        setGrantAttempt(null);
        try {
          sessionStorage.removeItem(grantStorageKey);
        } catch {
          /* хранилище недоступно */
        }
      }
      setMessage(
        status && status >= 400 && status < 500
          ? 'Начисление отклонено. Проверьте данные.'
          : 'Результат неизвестен. Повторите запрос с теми же данными.',
      );
    } finally {
      setBusy(false);
    }
  };

  const changeRank = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await api(`/members/${row.id}/change-rank`, {
        method: 'POST',
        body: JSON.stringify({ rank: newRank, comment }),
      });
      setMessage('Ранг изменён');
      onChanged();
    } catch (err) {
      const status = (err as { status?: number }).status;
      setMessage(
        status === 409
          ? 'Такой ранг уже стоит или это последний Глава'
          : 'Не удалось изменить ранг',
      );
    } finally {
      setBusy(false);
    }
  };

  /** Блокировка покинувшего гильдию (issue #149): активные ставки снимаются. */
  const block = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await api(`/members/${row.id}/block`, {
        method: 'POST',
        body: JSON.stringify({ comment: blockComment.trim() }),
      });
      setMessage('Участник заблокирован');
      onChanged();
    } catch (err) {
      const status = (err as { status?: number }).status;
      setMessage(
        status === 409 ? 'Уже заблокирован или блокировать нельзя' : 'Не удалось заблокировать',
      );
    } finally {
      setBusy(false);
    }
  };

  /** Пока запрос в полёте, окно не закрывается — итог покажется в нём же. */
  const close = () => {
    if (!busy) onClose();
  };

  return (
    <Modal title={row.nickname} onClose={close} wide>
      <div className="space-y-4">
        <div>
          <p className="text-sm text-secondary">
            Ранг: {RANK_LABELS[row.rank]} · Роль:{' '}
            {row.combatRole ? COMBAT_ROLE_LABELS[row.combatRole] : '—'}
          </p>
          <p>Класс: {formatWeapons(row.weapons ?? [])}</p>
        </div>

        {canBlock && (
          <div>
            <h3 className="mb-2 font-semibold text-primary">Блокировка</h3>
            <p className="mb-2 text-sm text-secondary">
              Для покинувших гильдию: вход закроется экраном «врата», активные ставки снимутся, ДКП
              и история сохранятся. Разблокировка — на вкладке «Заблокированные».
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={blockComment}
                onChange={(e) => setBlockComment(e.target.value)}
                placeholder="Причина блокировки (обязательна, попадёт в аудит)"
                minLength={3}
                maxLength={500}
                className="w-80 grow"
              />
              <Button
                variant="danger"
                onClick={block}
                disabled={busy || blockComment.trim().length < 3}
              >
                Заблокировать
              </Button>
            </div>
          </div>
        )}

        {canChangeRank && (
          <div>
            <h3 className="mb-2 font-semibold text-primary">Смена ранга</h3>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={newRank} onChange={(e) => setNewRank(e.target.value as Rank)}>
                {RANKS.filter(
                  (rank) => rank !== 'ADMIN' && (rank !== 'GUILD_LEADER' || canAssignLeader),
                ).map((rank) => (
                  <option key={rank} value={rank}>
                    {RANK_LABELS[rank]}
                  </option>
                ))}
              </Select>
              <Input
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Комментарий (обязателен, попадёт в аудит)"
                minLength={3}
                maxLength={500}
                className="w-80 grow"
              />
              <Button
                variant="danger"
                onClick={changeRank}
                disabled={busy || comment.length < 3 || newRank === row.rank}
              >
                Изменить ранг
              </Button>
            </div>
            {newRank === 'GUILD_LEADER' && <p>При передаче действующий Глава станет Рядовым.</p>}
          </div>
        )}

        {canGrantDkp && (
          <div>
            <h3 className="mb-2 font-semibold text-primary">Начислить ДКП: {row.nickname}</h3>
            <fieldset disabled={busy || !!grantAttempt} className="flex flex-wrap gap-2">
              <Field label="Сумма ДКП">
                <Input
                  type="number"
                  min={1}
                  max={2147483647}
                  step={1}
                  value={grantAmount}
                  onChange={(e) => setGrantAmount(e.target.value)}
                />
              </Field>
              <Field label="Комментарий">
                <Input
                  maxLength={500}
                  placeholder="Причина начисления (обязательна, попадёт в аудит)"
                  // Широкое поле причины: узкое обрезало и подсказку, и введённый текст.
                  className="w-80 grow"
                  value={grantComment}
                  onChange={(e) => setGrantComment(e.target.value)}
                />
              </Field>
            </fieldset>
            <p>
              Получатель: {row.nickname}; сумма: {grantAmount || '—'} ДКП.
            </p>
            <Button
              onClick={grant}
              disabled={
                busy ||
                (!grantAttempt &&
                  (!Number.isInteger(Number(grantAmount)) ||
                    Number(grantAmount) <= 0 ||
                    Number(grantAmount) > 2147483647 ||
                    grantComment.trim().length < 3))
              }
            >
              {grantAttempt ? 'Повторить начисление' : 'Начислить ДКП'}
            </Button>
          </div>
        )}

        {message && (
          <p ref={messageRef} role="status" className="text-sm text-primary">
            {message}
          </p>
        )}
        <Button onClick={close} disabled={busy}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}
