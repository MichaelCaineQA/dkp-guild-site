'use client';

import { useEffect, useState } from 'react';
import {
  isLootAwaitingHandoff,
  lootHandoffAt,
  type ItemOption,
  type LootLogRow,
} from '@dkp/shared';
import { api } from '../lib/api';
import { pageParams, usePagedQuery } from '../lib/pagination';
import {
  Badge,
  Button,
  Card,
  ErrorText,
  Field,
  ItemTooltip,
  LoadError,
  Muted,
  Pagination,
  SectionTitle,
  Select,
  Table,
} from './ui';

interface MemberRow {
  id: string;
  nickname: string;
}

/** Событие для фильтра: /events возвращает EventRow. */
interface EventOption {
  id: string;
  name: string;
  startsAt: string;
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Ссылка «всё полученное игроком» из профиля: ?loot-member=<id>. */
function initialMemberFilter(): string {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get('loot-member') ?? '';
}

/**
 * Лут-лог (issue #99, план 2.4/2.9): публичная история полученного лута —
 * кто что взял и за сколько. Только фактические выдачи: отменённые лоты
 * и лоты без выдачи здесь не представлены. Фильтры по игроку, событию
 * и предмету работают по одному и в сочетании.
 */
export function LootLog({ initialMember = initialMemberFilter() }: { initialMember?: string }) {
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [events, setEvents] = useState<EventOption[]>([]);
  const [items, setItems] = useState<ItemOption[]>([]);
  const [filtersError, setFiltersError] = useState<string | null>(null);

  const [memberFilter, setMemberFilter] = useState(initialMember);
  const [eventFilter, setEventFilter] = useState('');
  const [itemFilter, setItemFilter] = useState('');

  useEffect(() => {
    void Promise.all([
      api<MemberRow[]>('/members'),
      api<EventOption[]>('/events'),
      // полный список предметов для фильтра — страницами не режется (#389)
      api<ItemOption[]>('/items/options'),
    ])
      .then(([membersData, eventsData, itemsData]) => {
        setMembers(membersData);
        // свежие события сверху — удобнее выбирать в фильтре
        eventsData.sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt));
        setEvents(eventsData);
        setItems(itemsData);
      })
      .catch(() => setFiltersError('Не удалось загрузить данные для фильтров'));
  }, []);

  // Страницы лут-лога (#389): общая навигация, смена фильтра открывает первую.
  const rows = usePagedQuery<LootLogRow>({
    url: (page) =>
      `/auctions/loot-log?${pageParams(page, {
        memberId: memberFilter || null,
        eventId: eventFilter || null,
        itemId: itemFilter || null,
      })}`,
    limit: 50,
    resetKey: `${memberFilter}|${eventFilter}|${itemFilter}`,
  });

  function changeFilters(memberId: string, eventId: string, itemId: string) {
    setMemberFilter(memberId);
    setEventFilter(eventId);
    setItemFilter(itemId);
  }

  const hasFilters = !!(memberFilter || eventFilter || itemFilter);

  return (
    <Card id="loot-log" focusAnchor>
      <SectionTitle>Лут-лог</SectionTitle>
      <p className="mb-3 text-sm text-secondary">
        Кто что взял и за сколько. Стоимость — фактическая запись журнала ДКП; исправления не
        переписывают журнал.
      </p>
      {filtersError && <ErrorText>{filtersError}</ErrorText>}

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Field label="Игрок:">
          <Select
            value={memberFilter}
            onChange={(e) => changeFilters(e.target.value, eventFilter, itemFilter)}
            aria-label="Фильтр по игроку"
          >
            <option value="">все</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.nickname}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Событие:">
          <Select
            value={eventFilter}
            onChange={(e) => changeFilters(memberFilter, e.target.value, itemFilter)}
            aria-label="Фильтр по событию"
          >
            <option value="">все</option>
            {events.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Предмет:">
          <Select
            value={itemFilter}
            onChange={(e) => changeFilters(memberFilter, eventFilter, e.target.value)}
            aria-label="Фильтр по предмету"
          >
            <option value="">все</option>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </Select>
        </Field>
        {hasFilters && <Button onClick={() => changeFilters('', '', '')}>Сбросить</Button>}
      </div>

      {rows.error ? (
        <LoadError message="Не удалось загрузить лут-лог" onRetry={rows.reload} />
      ) : rows.loading ? (
        <p role="status">Загрузка лут-лога…</p>
      ) : (
        <>
          <Table>
            <thead>
              <tr>
                <Table.Th>Когда</Table.Th>
                <Table.Th>Предмет</Table.Th>
                <Table.Th>Получатель</Table.Th>
                <Table.Th>Событие</Table.Th>
                <Table.Th>Стоимость</Table.Th>
              </tr>
            </thead>
            <tbody>
              {rows.entries.map((row) => (
                <LootRow key={row.awardId} row={row} />
              ))}
              {rows.entries.length === 0 && (
                <tr>
                  <Table.Td colSpan={5}>
                    <Muted>
                      {hasFilters
                        ? 'По этим фильтрам лута нет'
                        : 'Лута пока нет — выдачи появятся после завершения лотов'}
                    </Muted>
                  </Table.Td>
                </tr>
              )}
            </tbody>
          </Table>
          <Pagination {...rows.pagination} label="Лут-лог" anchorId="loot-log" />
        </>
      )}
    </Card>
  );
}

function LootRow({ row }: { row: LootLogRow }) {
  // «Когда» — момент подтверждённой передачи; ожидающей выдаче времени
  // передачи ещё нет, у исторических записей оно неизвестно (#388).
  const awaiting = isLootAwaitingHandoff(row);
  return (
    <tr>
      <Table.Td className="whitespace-nowrap">{formatDateTime(lootHandoffAt(row))}</Table.Td>
      <Table.Td className="font-medium">
        <ItemTooltip itemId={row.itemId}>{row.itemName}</ItemTooltip>
        {row.rarity && (
          <>
            {' '}
            <Badge tone="neutral">{row.rarity}</Badge>
          </>
        )}
        {awaiting && (
          <>
            {' '}
            <Badge tone="warning">Ожидает выдачи</Badge>
          </>
        )}
      </Table.Td>
      <Table.Td>
        <a
          className="text-accent hover:underline"
          href={`/profiles/${encodeURIComponent(row.winnerId)}`}
        >
          {row.winnerName}
        </a>
      </Table.Td>
      <Table.Td>{row.eventName ?? <Muted>Хранилище гильдии</Muted>}</Table.Td>
      <Table.Td className="tabular-nums font-semibold">
        {row.finalPrice}
        {row.markupPct > 0 && (
          <>
            {' '}
            <Badge tone="warning" title="Наценка «чужому» классу">
              +{row.markupPct}%
            </Badge>
          </>
        )}
      </Table.Td>
    </tr>
  );
}
