'use client';
import { GearScoreStale } from './ui/gear-score-stale';
import { useEffect, useMemo, useState } from 'react';
import {
  COMBAT_ROLE_LABELS,
  RANK_LABELS,
  formatWeapons,
  type CombatRole,
  type Rank,
  type Weapon,
} from '@dkp/shared';
import { api } from '../lib/api';
import { DEFAULT_PAGE_SIZE, useClientPage } from '../lib/pagination';
import { Avatar } from './avatar';
import { Pagination } from './ui';

type Member = {
  avatar?: string | null;
  avatarColor?: string | null;
  id: string;
  nickname: string;
  rank: Rank;
  weapons: Weapon[];
  combatRole: CombatRole | null;
  packId: string | null;
  packName: string | null;
  kpId: string | null;
  kpName: string | null;
  gearScore: number | null;
  gearScoreStale?: boolean;
  attending: boolean;
};

const kpKey = (member: Member) => member.kpId ?? '';
const packKey = (member: Member) => `${kpKey(member)}|${member.packId ?? ''}`;

function groupBy(
  rows: readonly Member[],
  keyOf: (member: Member) => string,
): Map<string, Member[]> {
  const groups = new Map<string, Member[]>();
  for (const member of rows) {
    const key = keyOf(member);
    groups.set(key, [...(groups.get(key) ?? []), member]);
  }
  return groups;
}

/** Внутри пака идущие первыми, затем по нику; равные ники не путаются. */
const byAttending = (a: Member, b: Member) =>
  Number(b.attending) - Number(a.attending) ||
  a.nickname.localeCompare(b.nickname, 'ru') ||
  a.id.localeCompare(b.id);

/** Размещаем паки по порядку, без пака участники занимают отдельные места. */
function rosterPages(members: readonly Member[]) {
  const rows: Member[] = [];
  const pageStarts = [0];
  const append = (group: Member[]) => {
    const size = rows.length - pageStarts[pageStarts.length - 1];
    if (size > 0 && size + group.length > DEFAULT_PAGE_SIZE) pageStarts.push(rows.length);
    rows.push(...group);
  };
  for (const [, kpMembers] of groupBy(members, kpKey)) {
    for (const [, packMembers] of groupBy(kpMembers, packKey)) {
      packMembers.sort(byAttending);
      if (packMembers[0]?.packId) append(packMembers);
      else for (const member of packMembers) append([member]);
    }
  }
  return { rows, pageStarts };
}

export function EventRoster({ eventId }: { eventId: string }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setMembers(null);
    setError(false);
    api<Member[]>(`/events/${eventId}/roster`)
      .then((rows) => {
        if (active) setMembers(rows);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [eventId]);
  const { rows: ordered, pageStarts } = useMemo(() => rosterPages(members ?? []), [members]);
  const page = useClientPage(ordered, { resetKey: eventId, pageStarts });
  const wholeKp = groupBy(ordered, kpKey);
  const wholePack = groupBy(ordered, packKey);
  const count = (rows: Member[]) => `${rows.filter((m) => m.attending).length}/${rows.length}`;
  const progress = (rows: Member[]) => {
    const attending = rows.filter((member) => member.attending).length;
    return (
      <>
        {' '}
        — Будут {attending} из {rows.length}{' '}
        <progress
          aria-label={`Будут ${attending} из ${rows.length}`}
          value={attending}
          max={rows.length || 1}
        />
      </>
    );
  };
  return (
    <section
      className="mt-4 scroll-mt-24"
      id={`event-roster-${eventId}`}
      tabIndex={-1}
      aria-label="Участники ивента"
    >
      <h3 className="font-semibold">Участники {members && count(members)}</h3>
      {error && <p>Не удалось загрузить состав</p>}
      {!error && !members && <p role="status">Загрузка состава…</p>}
      {members?.length === 0 && <p>Нет приглашённых участников</p>}
      {[...groupBy(page.rows, kpKey).entries()].map(([kp, shown]) => {
        const kpAll = wholeKp.get(kp) ?? shown;
        return (
          <details key={kp} open>
            <summary>
              {kpAll[0]?.kpName ?? 'Без КП'}
              {progress(kpAll)}
            </summary>
            {[...groupBy(shown, packKey).entries()].map(([pack, packShown]) => {
              const packAll = wholePack.get(pack) ?? packShown;
              return (
                <details key={pack} open className="ml-3">
                  <summary>
                    {packAll[0]?.packName ?? 'Без пака'}
                    {progress(packAll)}
                  </summary>
                  <ul>
                    {[...packShown].sort(byAttending).map((member) => (
                      <li
                        key={member.id}
                        className="ml-3 flex min-w-0 items-center gap-2 py-1 text-sm"
                      >
                        <a
                          href={`/profiles/${encodeURIComponent(member.id)}`}
                          className="shrink-0"
                          aria-label={`Профиль: ${member.nickname}`}
                        >
                          <Avatar
                            avatar={member.avatar}
                            avatarColor={member.avatarColor}
                            nickname={member.nickname}
                          />
                        </a>
                        <span className="min-w-0 break-words">
                          <a
                            href={`/profiles/${encodeURIComponent(member.id)}`}
                            className="font-medium"
                          >
                            {member.nickname}
                            <GearScoreStale stale={member.gearScoreStale} />
                          </a>{' '}
                          · {RANK_LABELS[member.rank]} · {formatWeapons(member.weapons)} ·{' '}
                          {member.combatRole
                            ? COMBAT_ROLE_LABELS[member.combatRole]
                            : 'Роль не указана'}
                          {member.gearScore !== null && ` · GS ${member.gearScore}`} ·{' '}
                          {member.attending ? 'Будет' : 'Не будет'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })}
          </details>
        );
      })}
      <Pagination
        {...page.pagination}
        label="Участники ивента"
        hideOnSinglePage
        anchorId={`event-roster-${eventId}`}
      />
    </section>
  );
}
