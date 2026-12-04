import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { AbsenceListWhere, AbsencesDb, AbsencesActor, Clock } from './absences.service';
import { AbsencesService } from './absences.service';

/** «Сейчас» — фиксированный момент для всех тестов дедлайнов. */
const NOW = new Date('2026-03-10T12:00:00Z');

/** Группа игрока: пак (с лидером и КП) либо прямая группа. */
type Group = {
  pack?: { leaderId: string | null; kp: { leaderId: string | null } } | null;
  directKp?: { leaderId: string | null } | null;
};

interface AbsenceRecord {
  eventId?: string | null;
  id: string;
  memberId: string;
  dateFrom: Date;
  dateTo: Date;
  reason: string;
  status: string;
  /** Принадлежность автора: без неё игрок без пака и группы. */
  group?: Group;
}

/** Фильтр списка как в базе: свои, активные и заявки игроков своих пака/КП/группы. */
function matches(a: AbsenceRecord, where: AbsenceListWhere | undefined): boolean {
  if (where?.memberId && a.memberId !== where.memberId) return false;
  if (where?.status && a.status !== where.status) return false;
  const clauses = where?.member?.OR;
  if (!clauses) return true;
  const group: Group = a.group ?? {};
  return clauses.some((clause) => {
    if ('directKp' in clause) {
      return group.pack == null && group.directKp?.leaderId === clause.directKp.leaderId;
    }
    const pack = clause.pack;
    return 'kp' in pack
      ? group.pack?.kp.leaderId === pack.kp.leaderId
      : group.pack?.leaderId === pack.leaderId;
  });
}

function makeDb(seed: Array<Partial<AbsenceRecord> & { id: string }> = []) {
  const absences: AbsenceRecord[] = seed.map((a) => ({
    memberId: 'm-1',
    dateFrom: new Date('2026-03-20T00:00:00Z'),
    dateTo: new Date('2026-03-21T00:00:00Z'),
    reason: 'Отпуск',
    status: 'ACTIVE',
    ...a,
  }));
  const seen = new Set<string>();
  const attendance: Array<{ eventId: string; memberId: string; status: string }> = [];
  const audit: Array<Record<string, string | null>> = [];
  const listWhere: Array<AbsenceListWhere | undefined> = [];
  const events: Array<{ startsAt: Date; status: string }> = [
    { startsAt: new Date('2026-03-20T17:00:00Z'), status: 'PLANNED' }, // в периоде заявок
  ];
  const db: AbsencesDb = {
    member: {
      findMany: async () =>
        [...new Set(absences.map((a) => a.memberId))].map((id) => ({
          id,
          nickname: 'Игрок',
          packId: null,
          pack: null,
        })),
    },
    $transaction: async (work) => {
      const oldSeen = [...seen];
      const oldAudit = structuredClone(audit);
      try {
        return await work(db);
      } catch (error) {
        seen.clear();
        oldSeen.forEach((key) => seen.add(key));
        audit.splice(0, audit.length, ...oldAudit);
        throw error;
      }
    },
    absence: {
      findMany: async ({ where, skip = 0, take }) => {
        listWhere.push(where);
        return absences
          .filter((a) => matches(a, where))
          .sort((a, b) => b.dateFrom.getTime() - a.dateFrom.getTime() || b.id.localeCompare(a.id))
          .slice(skip, take === undefined ? undefined : skip + take)
          .map((a) => ({
            ...a,
            member: { nickname: 'Игрок', ...(a.group ?? {}) },
            seenBy: Array.from(seen)
              .filter((s) => s.startsWith(`${a.id}:`))
              .map((s) => ({ actorKey: s.split(':')[1]! })),
          }));
      },
      count: async ({ where }) => {
        listWhere.push(where);
        return absences.filter((a) => matches(a, where)).length;
      },
      findUnique: async ({ where }) => {
        const found = absences.find((a) => a.id === where.id);
        return found ? { ...found } : null;
      },
      create: async ({ data }) => {
        const created: AbsenceRecord = {
          id: `a-${absences.length + 1}`,
          status: 'ACTIVE',
          ...data,
        };
        absences.push(created);
        return created;
      },
      update: async ({ where, data }) => {
        const found = absences.find((a) => a.id === where.id)!;
        found.status = data.status;
        return found;
      },
    },
    absenceSeen: {
      createMany: async ({ data }) => {
        let count = 0;
        for (const row of data) {
          const key = `${row.absenceId}:${row.actorKey}`;
          if (!seen.has(key)) {
            seen.add(key);
            count++;
          }
        }
        return { count };
      },
    },
    event: {
      findUnique: async () => ({
        scope: 'GUILD',
        kpId: null,
        packId: null,
        startsAt: events[0].startsAt,
        endsAt: new Date(+events[0].startsAt + 3600000),
      }),
      findMany: async ({ where }) =>
        events.filter(
          (e) =>
            e.startsAt >= (where?.startsAt?.gte ?? new Date(0)) &&
            e.startsAt <= (where?.startsAt?.lte ?? new Date(8640000000000000)) &&
            (typeof where?.status === 'string'
              ? e.status === where.status
              : where?.status && 'notIn' in where.status
                ? !where.status.notIn.includes(e.status)
                : true),
        ),
    },
    attendance: {
      findUnique: async ({ where }) =>
        attendance.find(
          (a) =>
            a.eventId === where.eventId_memberId.eventId &&
            a.memberId === where.eventId_memberId.memberId,
        ) ?? null,
      create: async ({ data }) => {
        attendance.push({ ...data });
      },
    },
    auditLog: {
      create: async ({ data }) => {
        audit.push({
          actorMemberId: data.actorMemberId,
          action: data.action,
          entityType: data.entityType,
          entityId: data.entityId,
          comment: data.comment ?? null,
        });
      },
    },
  };
  return { db, absences, seen, attendance, audit, events, listWhere };
}

const ACTOR: AbsencesActor = { memberId: 'm-1', isAdmin: false, rank: 'MEMBER' };

const LEADER: AbsencesActor = { memberId: 'm-lead', isAdmin: false, rank: 'GUILD_LEADER' };

const SETTINGS = { deadlineBeforeStartSec: 180 };
const clock: Clock = () => NOW;

function createBody(overrides: Record<string, unknown> = {}) {
  return {
    dateFrom: '2026-03-20T00:00:00Z',
    dateTo: '2026-03-21T00:00:00Z',
    reason: 'Отпуск за городом',
    ...overrides,
  };
}

describe('AbsencesService.create', () => {
  it('лидер КП оформляет отсутствие участника другого пака своей КП', async () => {
    const { db, absences, audit } = makeDb();
    db.member.findMany = async () => [
      {
        id: 'target',
        nickname: 'Игрок',
        packId: 'p2',
        pack: { kpId: 'kp', leaderId: 'other', kp: { leaderId: 'm-1' } },
      },
    ];
    await new AbsencesService(db, SETTINGS, clock).create(
      'm-1',
      createBody({ memberId: 'target' }),
      ACTOR,
    );
    expect(absences[0].memberId).toBe('target');
    expect(audit[0].actorMemberId).toBe('m-1');
  });

  it('лидер пака не может оформить отсутствие участника чужого пака', async () => {
    const { db, absences } = makeDb();
    db.member.findMany = async () => [
      {
        id: 'target',
        nickname: 'Игрок',
        packId: 'p2',
        pack: { kpId: 'kp', leaderId: 'other', kp: { leaderId: 'other' } },
      },
    ];
    await expect(
      new AbsencesService(db, SETTINGS, clock).create(
        'm-1',
        createBody({ memberId: 'target' }),
        ACTOR,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(absences).toHaveLength(0);
  });

  it('лидер пака оформляет отсутствие своего участника', async () => {
    const { db, absences } = makeDb();
    db.member.findMany = async () => [
      {
        id: 'target',
        nickname: 'Игрок',
        packId: 'p1',
        pack: { kpId: 'kp', leaderId: 'm-1', kp: { leaderId: 'other' } },
      },
    ];
    await new AbsencesService(db, SETTINGS, clock).create(
      'm-1',
      createBody({ memberId: 'target' }),
      ACTOR,
    );
    expect(absences[0].memberId).toBe('target');
  });
  it('создаёт заявку на будущий период, пишет аудит', async () => {
    const { db, audit } = makeDb();
    const service = new AbsencesService(db, SETTINGS, clock);

    const result = await service.create('m-1', createBody(), ACTOR);
    expect(result.id).toBeDefined();
    expect(audit[0]).toMatchObject({ action: 'ABSENCE_CREATE', entityType: 'Absence' });
  });

  it('задним числом — 409', async () => {
    const { db } = makeDb();
    const service = new AbsencesService(db, SETTINGS, clock);

    await expect(
      service.create(
        'm-1',
        createBody({ dateFrom: '2026-03-01T00:00:00Z', dateTo: '2026-03-02T00:00:00Z' }),
        ACTOR,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('меньше 3 минут до старта — заявка сохраняет границу допустимости', async () => {
    const { db, events } = makeDb();
    // Ивент через 2 минуты — в периоде заявки
    events.push({ startsAt: new Date('2026-03-10T12:02:00Z'), status: 'PLANNED' });
    const service = new AbsencesService(db, SETTINGS, clock);

    await expect(
      service.create(
        'm-1',
        createBody({ dateFrom: '2026-03-10T00:00:00Z', dateTo: '2026-03-11T00:00:00Z' }),
        ACTOR,
      ),
    ).resolves.toBeDefined();
  });

  it('начавшийся ивент не блокирует заявку на остаток дня', async () => {
    const { db, events } = makeDb();
    events.push({ startsAt: new Date('2026-03-10T11:00:00Z'), status: 'RUNNING' }); // начался час назад
    const service = new AbsencesService(db, SETTINGS, clock);

    await expect(
      service.create(
        'm-1',
        createBody({ dateFrom: '2026-03-10T00:00:00Z', dateTo: '2026-03-11T00:00:00Z' }),
        ACTOR,
      ),
    ).resolves.toBeDefined();
  });
});

describe('AbsencesService.cancel', () => {
  it('свою заявку до начала ивента — можно, с аудитом', async () => {
    const { db, audit } = makeDb([{ id: 'a-1' }]);
    const service = new AbsencesService(db, SETTINGS, clock);

    const result = await service.cancel('a-1', ACTOR);
    expect(result).toEqual({ ok: true });
    expect(audit[0]).toMatchObject({ action: 'ABSENCE_CANCEL' });
  });

  it('чужую заявку — 403', async () => {
    const { db } = makeDb([{ id: 'a-1', memberId: 'm-2' }]);
    const service = new AbsencesService(db, SETTINGS, clock);

    await expect(service.cancel('a-1', ACTOR)).rejects.toThrow(ForbiddenException);
  });

  it('при отмене проверяет также идущие и завершённые события периода', async () => {
    const { db, events } = makeDb([
      { id: 'a-1', dateFrom: new Date('2026-03-10'), dateTo: new Date('2026-03-11') },
    ]);
    events.push({ startsAt: new Date('2026-03-10T11:00:00Z'), status: 'RUNNING' });
    await expect(new AbsencesService(db, SETTINGS, clock).cancel('a-1', ACTOR)).rejects.toThrow(
      ConflictException,
    );
  });

  it('ивент уже начался — 409', async () => {
    const { db } = makeDb([
      {
        id: 'a-1',
        dateFrom: new Date('2026-03-10T00:00:00Z'),
        dateTo: new Date('2026-03-11T00:00:00Z'),
      },
    ]);
    (db.event.findMany as unknown) = async () => [{ startsAt: new Date('2026-03-10T11:00:00Z') }];
    const service = new AbsencesService(db, SETTINGS, clock);
    await expect(service.cancel('a-1', ACTOR)).rejects.toThrow(ConflictException);
  });
});

describe('AbsencesService.markSeen', () => {
  it('лидер КП автора может отметить отсутствие', async () => {
    const { db, seen } = makeDb([{ id: 'a-1' }]);
    const findUnique = db.absence.findUnique;
    db.absence.findUnique = async (args) => {
      const row = await findUnique(args);
      return (
        row && {
          ...row,
          member: { pack: { leaderId: 'pack-leader', kp: { leaderId: 'kp-leader' } } },
        }
      );
    };
    await new AbsencesService(db, SETTINGS, clock).markSeen('a-1', {
      memberId: 'kp-leader',
      isAdmin: false,
      rank: 'MEMBER',
    });
    expect(seen.has('a-1:kp-leader')).toBe(true);
  });
  it('лидер другого пака не может отметить отсутствие', async () => {
    const { db, seen } = makeDb([{ id: 'a-1' }]);
    const findUnique = db.absence.findUnique;
    db.absence.findUnique = async (args) => {
      const row = await findUnique(args);
      return (
        row && {
          ...row,
          member: { pack: { leaderId: 'pack-leader', kp: { leaderId: 'kp-leader' } } },
        }
      );
    };
    await expect(
      new AbsencesService(db, SETTINGS, clock).markSeen('a-1', {
        memberId: 'other',
        isAdmin: false,
        rank: 'MEMBER',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(seen.size).toBe(0);
  });
  it.each(['MEMBER', 'OFFICER'])(
    'ранг %s без дополнительных прав не ставит Увидел',
    async (rank) => {
      const { db, seen } = makeDb([{ id: 'a-1' }]);
      await expect(
        new AbsencesService(db, SETTINGS, clock).markSeen('a-1', { ...ACTOR, rank }),
      ).rejects.toThrow(ForbiddenException);
      expect(seen.size).toBe(0);
    },
  );
  it('резервный админ без Member ставит отметку; сбой аудита откатывает её', async () => {
    const { db, seen, audit } = makeDb([{ id: 'a-1' }]);
    const service = new AbsencesService(db, SETTINGS, clock);
    const admin = { memberId: null, isAdmin: true, rank: null };
    await service.markSeen('a-1', admin);
    expect(seen.has('a-1:system-admin')).toBe(true);
    expect(audit[0]!.actorMemberId).toBeNull();
    db.auditLog.create = async () => {
      throw new Error('audit failure');
    };
    await expect(service.markSeen('a-1', LEADER)).rejects.toThrow('audit failure');
    expect(seen.has('a-1:m-lead')).toBe(false);
  });
  it('глава ставит «Увидел» — идемпотентно, статус заявки не меняется (офицер больше не может — решение владельца)', async () => {
    const { db, seen, absences, audit } = makeDb([{ id: 'a-1' }]);
    const service = new AbsencesService(db, SETTINGS, clock);

    await expect(service.markSeen('a-1', LEADER)).resolves.toEqual({ ok: true });
    await expect(service.markSeen('a-1', LEADER)).resolves.toEqual({ ok: true }); // повтор — не ошибка
    expect(seen.has('a-1:m-lead')).toBe(true);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'ABSENCE_SEEN',
      entityId: 'a-1',
      actorMemberId: 'm-lead',
    });
    expect(absences[0]!.status).toBe('ACTIVE'); // «Увидел» на статус не влияет
  });

  it('рядовой не может ставить «Увидел» — 403', async () => {
    const { db } = makeDb([{ id: 'a-1' }]);
    const service = new AbsencesService(db, SETTINGS, clock);

    await expect(service.markSeen('a-1', ACTOR)).rejects.toThrow(ForbiddenException);
  });
});

describe('AbsencesService.forEvent / markExcusedForFinishedEvent', () => {
  it('использует сохранённый интервал события при запросе по его ID', async () => {
    const { db } = makeDb([
      {
        id: 'a',
        dateFrom: new Date('2026-03-20T17:30:00Z'),
        dateTo: new Date('2026-03-20T18:30:00Z'),
      },
    ]);
    db.event.findUnique = async () => ({
      scope: 'GUILD',
      kpId: null,
      packId: null,
      startsAt: new Date('2026-03-20T17:00:00Z'),
      endsAt: new Date('2026-03-20T18:00:00Z'),
    });
    const service = new AbsencesService(db, SETTINGS, clock);
    expect(
      await service.forEventId('event', { memberId: 'm-1', isAdmin: false, rank: 'MEMBER' }),
    ).toHaveLength(1);
  });
  it('добровольный ивент не покрывается отсутствиями — список пуст (#352)', async () => {
    const { db } = makeDb([
      {
        id: 'a',
        dateFrom: new Date('2026-03-20T17:30:00Z'),
        dateTo: new Date('2026-03-20T18:30:00Z'),
      },
    ]);
    db.event.findUnique = async () => ({
      scope: 'GUILD',
      kpId: null,
      packId: null,
      startsAt: new Date('2026-03-20T17:00:00Z'),
      endsAt: new Date('2026-03-20T18:00:00Z'),
      participation: 'VOLUNTARY',
    });
    const service = new AbsencesService(db, SETTINGS, clock);
    expect(
      await service.forEventId('event', { memberId: 'm-1', isAdmin: false, rank: 'MEMBER' }),
    ).toEqual([]);
    expect(
      await service.forEvent(
        new Date('2026-03-20T17:00:00Z'),
        'event',
        { memberId: 'm-1', isAdmin: false, rank: 'MEMBER' },
        new Date('2026-03-20T18:00:00Z'),
        'VOLUNTARY',
      ),
    ).toEqual([]);
  });
  it('не раскрывает причину чужой заявки рядовому, но показывает автору и руководству', async () => {
    const { db } = makeDb([{ id: 'a-1', memberId: 'm-1', reason: 'Личная причина' }]);
    const service = new AbsencesService(db, SETTINGS, clock);
    const date = new Date('2026-03-20T17:00:00Z');
    for (const actor of [
      { memberId: 'm-1', isAdmin: false, rank: 'MEMBER' },
      { memberId: 'm-2', isAdmin: false, rank: 'GUILD_LEADER' },
      { memberId: null, isAdmin: true, rank: null },
    ])
      expect((await service.forEvent(date, undefined, actor))[0]?.reason).toBe('Личная причина');
    expect(
      (
        await service.forEvent(date, undefined, { memberId: 'm-2', isAdmin: false, rank: 'MEMBER' })
      )[0]?.reason,
    ).toBeNull();
    expect(
      (
        await service.forEvent(date, undefined, {
          memberId: 'm-2',
          isAdmin: false,
          rank: 'OFFICER',
        })
      )[0]?.reason,
    ).toBeNull();
  });

  it('показывает причину лидеру пака автора, но не лидеру другого пака', async () => {
    const { db } = makeDb([{ id: 'a-1', memberId: 'm-1', reason: 'Личная причина' }]);
    const findMany = db.absence.findMany;
    db.absence.findMany = async (args) =>
      (await findMany(args)).map((row) => ({
        ...row,
        member: { ...row.member, pack: { leaderId: 'pack-leader', kp: { leaderId: 'kp-leader' } } },
      }));
    const service = new AbsencesService(db, SETTINGS, clock);
    const date = new Date('2026-03-20T17:00:00Z');
    const actor = { memberId: 'pack-leader', isAdmin: false, rank: 'MEMBER' };
    expect((await service.forEvent(date, undefined, actor))[0]?.reason).toBe('Личная причина');
    expect(
      (await service.forEvent(date, undefined, { ...actor, memberId: 'kp-leader' }))[0]?.reason,
    ).toBe('Личная причина');
    expect(
      (await service.forEvent(date, undefined, { ...actor, memberId: 'other-leader' }))[0]?.reason,
    ).toBeNull();
  });
  it('находит заявки, покрывающие дату ивента', async () => {
    const { db } = makeDb([
      { id: 'a-1', memberId: 'm-1' }, // 20–21 марта — покрывает ивент 20-го
      {
        id: 'a-2',
        memberId: 'm-2',
        dateFrom: new Date('2026-03-25T00:00:00Z'),
        dateTo: new Date('2026-03-26T00:00:00Z'),
      },
    ]);
    const service = new AbsencesService(db, SETTINGS, clock);

    const rows = await service.forEvent(new Date('2026-03-20T17:00:00Z'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'a-1', memberId: 'm-1' });
  });

  it('отсутствие на ивент не переходит на другой одновременный ивент', async () => {
    const { db } = makeDb([{ id: 'a-1', eventId: 'e-1' }]);
    const service = new AbsencesService(db, SETTINGS, clock);
    expect(await service.forEvent(new Date('2026-03-20T17:00:00Z'), 'e-2')).toEqual([]);
    expect(await service.forEvent(new Date('2026-03-28T17:00:00Z'), 'e-1')).toHaveLength(1);
  });

  it('при завершении ивента отсутствующим ставится EXCUSED_ABSENCE', async () => {
    const { db, attendance } = makeDb([
      { id: 'a-1', memberId: 'm-1' },
      { id: 'a-2', memberId: 'm-2' },
    ]);
    const service = new AbsencesService(db, SETTINGS, clock);

    const marked = await service.markExcusedForFinishedEvent(
      'e-1',
      new Date('2026-03-20T17:00:00Z'),
    );
    expect(marked).toBe(2);
    // порядок отметок не важен: заявки одного периода идут новые сверху (id в конце сортировки)
    expect(attendance.map((row) => row.memberId).sort()).toEqual(['m-1', 'm-2']);
    expect(attendance.every((row) => row.status === 'EXCUSED_ABSENCE')).toBe(true);
  });

  it('ревизия: не перезаписывает существующие отметки (чек-ин PASSED остаётся)', async () => {
    const { db, attendance } = makeDb([{ id: 'a-1', memberId: 'm-1' }]);
    // m-1 пришёл и отметился кодом до закрытия ивента
    attendance.push({ eventId: 'e-1', memberId: 'm-1', status: 'PRESENT' });
    const service = new AbsencesService(db, SETTINGS, clock);

    const marked = await service.markExcusedForFinishedEvent(
      'e-1',
      new Date('2026-03-20T17:00:00Z'),
    );
    expect(marked).toBe(0); // никого нового не отметили
    expect(attendance).toEqual([{ eventId: 'e-1', memberId: 'm-1', status: 'PRESENT' }]);
  });
});

describe('AbsencesService.list', () => {
  const IN_PACK: Group = {
    pack: { leaderId: 'pack-leader', kp: { leaderId: 'kp-leader' } },
  };
  // прямая группа — это та же КП без пака: её лидер видит и пак, и прямых участников
  const IN_KG: Group = { directKp: { leaderId: 'kp-leader' } };
  const day = (index: number) => new Date(Date.UTC(2026, 2, 1 + index));

  it('свои заявки возвращает с отметками «Увидел»', async () => {
    const { db, seen } = makeDb([
      { id: 'a-1', memberId: 'm-1' },
      { id: 'a-2', memberId: 'm-2' },
    ]);
    seen.add('a-1:m-off');
    const service = new AbsencesService(db, SETTINGS, clock);

    const mine = await service.list('m-1');
    expect(mine.total).toBe(1);
    expect(mine.entries).toHaveLength(1);
    expect(mine.entries[0]!.seenBy).toEqual(['m-off']);

    const all = await service.list();
    expect(all.total).toBe(2);
    expect(all.entries).toHaveLength(2);
  });

  it('лидер пака без права absence.see получает только заявки своего пака — фильтром в базе (#389)', async () => {
    const { db, listWhere } = makeDb([
      { id: 'a-pack', memberId: 'm-1', group: IN_PACK, dateFrom: day(3) },
      {
        id: 'a-other-pack',
        memberId: 'm-2',
        dateFrom: day(2),
        group: { pack: { leaderId: 'someone', kp: { leaderId: 'kp-leader' } } },
      },
      { id: 'a-kg', memberId: 'm-3', group: IN_KG, dateFrom: day(1) },
      {
        id: 'a-foreign',
        memberId: 'm-5',
        dateFrom: new Date(day(1).getTime() + 1),
        group: { pack: { leaderId: 'someone', kp: { leaderId: 'other-kp' } } },
      },
      { id: 'a-free', memberId: 'm-4', dateFrom: day(0) },
    ]);
    const service = new AbsencesService(db, SETTINGS, clock);
    const leader: AbsencesActor = { memberId: 'pack-leader', isAdmin: false, rank: 'MEMBER' };

    const packLeader = await service.list(undefined, leader);
    expect(packLeader.total).toBe(1);
    expect(packLeader.entries.map((row) => row.id)).toEqual(['a-pack']);
    // права применены до среза: в базе отобраны заявки игроков своих пака, КП и группы
    expect(listWhere[0]).toEqual({
      status: 'ACTIVE',
      member: {
        OR: [
          { pack: { leaderId: 'pack-leader' } },
          { pack: { kp: { leaderId: 'pack-leader' } } },
          { pack: null, directKp: { leaderId: 'pack-leader' } },
        ],
      },
    });

    // лидер КП видит все паки своей КП и её прямых участников, но не чужую КП
    const kgLeader = await service.list(undefined, { ...leader, memberId: 'kp-leader' });
    expect(kgLeader.entries.map((row) => row.id)).toEqual(['a-pack', 'a-other-pack', 'a-kg']);
    const other = await service.list(undefined, { ...leader, memberId: 'nobody' });
    expect(other).toMatchObject({ entries: [], total: 0 });
    const foreignKp = await service.list(undefined, { ...leader, memberId: 'other-kp' });
    expect(foreignKp.entries.map((row) => row.id)).toEqual(['a-foreign']);
  });

  it('Глава и Админ видят все заявки без фильтра по группам', async () => {
    const { db, listWhere } = makeDb([
      { id: 'a-pack', memberId: 'm-1', group: IN_PACK },
      { id: 'a-free', memberId: 'm-4' },
    ]);
    const service = new AbsencesService(db, SETTINGS, clock);

    const leader: AbsencesActor = { memberId: 'leader', isAdmin: false, rank: 'GUILD_LEADER' };
    expect((await service.list(undefined, leader)).entries).toHaveLength(2);
    const admin: AbsencesActor = { memberId: null, isAdmin: true, rank: null };
    expect((await service.list(undefined, admin)).total).toBe(2);
    expect(listWhere.every((where) => where?.member === undefined)).toBe(true);
  });

  it('без права и без игрового персонажа список пуст, база не читается', async () => {
    const { db, listWhere } = makeDb([{ id: 'a-1' }]);
    const service = new AbsencesService(db, SETTINGS, clock);
    expect(
      await service.list(undefined, { memberId: null, isAdmin: false, rank: 'MEMBER' }),
    ).toEqual({ entries: [], total: 0 });
    // «свои» без персонажа — тоже пусто, а не все заявки гильдии
    expect(await service.list(null)).toEqual({ entries: [], total: 0 });
    expect(listWhere).toHaveLength(0);
  });

  it('страницы: срез в базе, общее число, без пропусков и дублей (#389)', async () => {
    const { db } = makeDb(
      Array.from({ length: 25 }, (_, index) => ({
        id: `a-${String(index).padStart(2, '0')}`,
        dateFrom: day(index),
      })),
    );
    const service = new AbsencesService(db, SETTINGS, clock);

    const first = await service.list(undefined, undefined, {});
    expect(first.total).toBe(25);
    expect(first.entries).toHaveLength(20);
    // новые сверху
    expect(first.entries[0]!.id).toBe('a-24');

    const second = await service.list(undefined, undefined, { limit: '20', offset: '20' });
    expect(second.entries.map((row) => row.id)).toEqual(['a-04', 'a-03', 'a-02', 'a-01', 'a-00']);
    const ids = [...first.entries, ...second.entries].map((row) => row.id);
    expect(new Set(ids).size).toBe(25);
  });

  it('некорректные параметры страницы отклоняются до базы', async () => {
    const { db, listWhere } = makeDb([{ id: 'a-1' }]);
    await expect(
      new AbsencesService(db, SETTINGS, clock).list(undefined, undefined, { limit: 999 }),
    ).rejects.toThrow();
    expect(listWhere).toHaveLength(0);
  });
});
