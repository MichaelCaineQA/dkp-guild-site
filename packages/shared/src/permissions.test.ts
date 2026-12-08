import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  RAID_LEAD_ACTIONS,
  can,
  canCreateEvent,
  canDecideLotOutcome,
  canManageEvent,
  isEventEditable,
  isVoluntaryOrganizer,
  permissionsOf,
  rankAtLeast,
  type Permission,
  type PermissionActor,
} from './permissions';
import type { Rank } from './domain';

const actor = (partial: Partial<PermissionActor>): PermissionActor => ({
  rank: 'MEMBER',
  memberId: 'm-self',
  isAdmin: false,
  ...partial,
});

const ALL_RANKS: Rank[] = ['GUILD_LEADER', 'ADMIN', 'OFFICER', 'MEMBER'];

/** Ожидания матрицы 2.6: право → кто может (кроме РЛ ивента и админа). */
const EXPECTED: Record<Permission, Rank[]> = {
  'members.manage': ['GUILD_LEADER', 'ADMIN'],
  'members.change_rank': ['GUILD_LEADER', 'ADMIN'],
  'members.view_roster': ALL_RANKS,
  'org.create_kp': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
  'org.create_pack': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
  'org.edit_kp': ['GUILD_LEADER', 'ADMIN'],
  'org.move_member': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
  'link_requests.review': ['GUILD_LEADER', 'ADMIN'],
  'settings.manage': ['GUILD_LEADER', 'ADMIN'],
  'rules.edit': ['GUILD_LEADER', 'ADMIN'],
  'events.manage': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
  'events.conduct': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
  'attendance.manual': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
  'absence.see': ['GUILD_LEADER', 'ADMIN'],
  'dkp.penalty': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
  'dkp.grant': ['GUILD_LEADER', 'ADMIN'],
  'items.manage': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
  'auction.bid': ALL_RANKS,
  'auctions.create': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
  'auctions.confirm_handoff': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
  'profile.view': ALL_RANKS,
  'profile.edit_own': ALL_RANKS,
  'audit.view': ['GUILD_LEADER', 'ADMIN', 'OFFICER'],
};

describe('can: матрица прав 2.6', () => {
  // Проверяем каждое право на каждом ранге — полная таблица в тестах.
  for (const permission of PERMISSIONS) {
    const allowed = EXPECTED[permission];
    it(`${permission}: точно заявленным рангам`, () => {
      for (const rank of ALL_RANKS) {
        const verdict = can(actor({ rank }), permission);
        expect(verdict, `${rank} × ${permission}`).toBe(allowed.includes(rank));
      }
    });
  }

  it('непривязанный аккаунт (rank=null) не может ничего', () => {
    for (const permission of PERMISSIONS) {
      expect(can(actor({ rank: null, memberId: null }), permission)).toBe(false);
    }
  });

  it('резервный админ (isAdmin, без Member) может всё', () => {
    for (const permission of PERMISSIONS) {
      expect(can(actor({ rank: null, memberId: null, isAdmin: true }), permission)).toBe(true);
    }
  });
});

describe('can: права «РЛ ивента»', () => {
  // Актор-фикстура — memberId 'm-self', значит «свой» ивент — raidLeadId 'm-self'.
  const event = { raidLeadId: 'm-self' };

  it('рядовой-РЛ ведёт свой ивент (conduct/manual/see), но не создаёт ивенты', () => {
    const rl = actor({ rank: 'MEMBER' });
    expect(can(rl, 'events.conduct', event)).toBe(true);
    expect(can(rl, 'attendance.manual', event)).toBe(true);
    expect(can(rl, 'absence.see', event)).toBe(false); // «Увидел» — больше не право РЛ (решение владельца)
    expect(can(rl, 'events.manage', event)).toBe(false);
    expect(can(rl, 'members.manage', event)).toBe(false);
  });

  it('права РЛ не действуют на чужом ивенте и без target', () => {
    const rl = actor({ rank: 'MEMBER' });
    expect(can(rl, 'events.conduct', { raidLeadId: 'm-other' })).toBe(false);
    expect(can(rl, 'events.conduct')).toBe(false);
  });

  it('права РЛ не расширяются на действия вне множества РЛ', () => {
    for (const permission of PERMISSIONS) {
      const memberIsRl = can(actor({ rank: 'MEMBER' }), permission, event);
      if (!RAID_LEAD_ACTIONS.has(permission)) {
        expect(memberIsRl, `${permission} не должно быть правом РЛ`).toBe(
          can(actor({ rank: 'MEMBER' }), permission),
        );
      }
    }
  });
});

describe('rankAtLeast / permissionsOf', () => {
  it('глава и админ равны в иерархии, офицер выше рядового', () => {
    expect(rankAtLeast('GUILD_LEADER', 'ADMIN')).toBe(true);
    expect(rankAtLeast('ADMIN', 'GUILD_LEADER')).toBe(true);
    expect(rankAtLeast('OFFICER', 'MEMBER')).toBe(true);
    expect(rankAtLeast('MEMBER', 'OFFICER')).toBe(false);
  });

  it('permissionsOf: у рядового только права рядового', () => {
    const memberPerms = permissionsOf(actor({ rank: 'MEMBER' }));
    expect(memberPerms).toEqual(
      expect.arrayContaining(['members.view_roster', 'auction.bid', 'profile.edit_own']),
    );
    expect(memberPerms).not.toContain('members.manage');
    expect(memberPerms).not.toContain('members.change_rank');
  });

  it('permissionsOf: у главы всё', () => {
    expect(permissionsOf(actor({ rank: 'GUILD_LEADER' }))).toHaveLength(PERMISSIONS.length);
  });
});

describe('права существующего ивента и финальные состояния', () => {
  it('Офицер проводит ивент, созданный и назначенный другим игрокам', () => {
    const officer = actor({ rank: 'OFFICER' });
    const event = { raidLeadId: 'm-rl', creatorId: 'm-author' };
    expect(can(officer, 'events.conduct', event)).toBe(true);
  });
  it('автор с рангом Рядовой проводит ивент только по назначению РЛ', () => {
    expect(
      can(actor({ rank: 'MEMBER' }), 'events.conduct', {
        raidLeadId: 'other',
        creatorId: 'm-self',
      }),
    ).toBe(false);
  });
  it('рядовой РЛ управляет своим ивентом, но не создаёт новый', () => {
    expect(canManageEvent(actor({}), { raidLeadId: 'm-self' })).toBe(true);
    expect(canManageEvent(actor({}), { raidLeadId: 'other' })).toBe(false);
    expect(can(actor({}), 'events.manage')).toBe(false);
    expect(canManageEvent(actor({ rank: null }), { raidLeadId: 'm-self' })).toBe(false);
  });
  it.each(['FINALIZING', 'FINISHED', 'CANCELLED'])(
    '%s не допускает обычное редактирование',
    (status) => {
      // «Подведение итогов» (#399): рейд окончен, параметры и РЛ не меняются.
      expect(isEventEditable(status)).toBe(false);
    },
  );
  it.each(['PLANNED', 'RUNNING'])('%s допускает редактирование', (status) => {
    expect(isEventEditable(status)).toBe(true);
  });
});

describe('добровольные ивенты: организатор и создание (#351)', () => {
  const voluntary = {
    participation: 'VOLUNTARY' as const,
    creatorId: 'm-self',
    raidLeadId: 'm-self',
  };

  it('организатор (создатель) с рангом Рядовой управляет своим добровольным ивентом', () => {
    expect(canManageEvent(actor({ rank: 'MEMBER' }), voluntary)).toBe(true);
    expect(can(actor({ rank: 'MEMBER' }), 'events.conduct', voluntary)).toBe(true); // как РЛ
  });

  it('право организатора привязано к creatorId и не теряется при смене РЛ', () => {
    expect(canManageEvent(actor({ rank: 'MEMBER' }), { ...voluntary, raidLeadId: 'other' })).toBe(
      true,
    );
  });

  it('чужой добровольный ивент рядовому не подчиняется', () => {
    expect(
      canManageEvent(actor({ rank: 'MEMBER' }), {
        ...voluntary,
        creatorId: 'other',
        raidLeadId: 'other',
      }),
    ).toBe(false);
    expect(
      isVoluntaryOrganizer(actor({ rank: 'MEMBER' }), { ...voluntary, creatorId: 'other' }),
    ).toBe(false);
  });

  it('режим MANDATORY организаторского права не даёт: автор без назначения РЛ не управляет', () => {
    expect(
      canManageEvent(actor({ rank: 'MEMBER' }), {
        participation: 'MANDATORY',
        creatorId: 'm-self',
        raidLeadId: 'other',
      }),
    ).toBe(false);
  });

  it('создание: обязательный — офицерам+, добровольный — любому активному участнику', () => {
    expect(canCreateEvent(actor({ rank: 'OFFICER' }), 'MANDATORY')).toBe(true);
    expect(canCreateEvent(actor({ rank: 'MEMBER' }), 'MANDATORY')).toBe(false);
    expect(canCreateEvent(actor({ rank: 'MEMBER' }), 'VOLUNTARY')).toBe(true);
    expect(canCreateEvent(actor({ rank: null, memberId: null, isAdmin: true }), 'VOLUNTARY')).toBe(
      true,
    );
  });
});

describe('canDecideLotOutcome: досрочное завершение и ручной победитель', () => {
  it('решают только Глава и Админ, РЛ — нет (план 6, п. 8)', () => {
    expect(canDecideLotOutcome(actor({ rank: 'GUILD_LEADER' }))).toBe(true);
    expect(canDecideLotOutcome(actor({ rank: 'ADMIN' }))).toBe(true);
    expect(canDecideLotOutcome(actor({ rank: 'OFFICER', memberId: 'rl' }))).toBe(false);
    expect(canDecideLotOutcome(actor({ rank: 'MEMBER', memberId: 'rl' }))).toBe(false);
  });

  it('резервный админ без Member решает, не привязанный к Member — нет', () => {
    expect(canDecideLotOutcome(actor({ rank: null, isAdmin: true }))).toBe(true);
    expect(canDecideLotOutcome(actor({ rank: null, isAdmin: false }))).toBe(false);
  });
});

describe('подтверждение выдачи предмета лота (auctions.confirm_handoff, #388)', () => {
  it('право у Главы, Админа и Офицера; рядовой — даже назначенный РЛ — его не получает', () => {
    for (const rank of ['GUILD_LEADER', 'ADMIN', 'OFFICER'] as const) {
      expect(can(actor({ rank }), 'auctions.confirm_handoff')).toBe(true);
    }
    // Назначение РЛ не входит в право: для лота вне ивента РЛ нет (план 2.4/2.6).
    expect(
      can(actor({ rank: 'MEMBER' }), 'auctions.confirm_handoff', { raidLeadId: 'm-self' }),
    ).toBe(false);
    expect(RAID_LEAD_ACTIONS.has('auctions.confirm_handoff')).toBe(false);
  });

  it('резервный админ и привязанный участник без ранга', () => {
    expect(can(actor({ rank: null, isAdmin: true }), 'auctions.confirm_handoff')).toBe(true);
    expect(can(actor({ rank: null }), 'auctions.confirm_handoff')).toBe(false);
  });
});
