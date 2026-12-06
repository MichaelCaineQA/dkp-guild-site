import { serializable } from '../prisma/serializable';
import type { Prisma } from '@prisma/client';
import { enqueueAbsenceNotification } from '../discord-notifications/absence-notifications';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  absenceCoversEvent,
  absenceSeenActorKey,
  absenceDeadlineError,
  absencesQuerySchema,
  canCancelAbsence,
  can,
  createAbsenceSchema,
  parseSettingValue,
  isEventInvitee,
  type EventScopeInput,
  type CreateAbsenceInput,
  type Page,
} from '@dkp/shared';
import type { AuditWriter } from '../members/members.service';

type AbsenceGroup = {
  pack?: { leaderId: string | null; kp: { leaderId: string | null } } | null;
  directKp?: { leaderId: string | null } | null;
};
const absenceGroupFields = {
  pack: { select: { leaderId: true, kp: { select: { leaderId: true } } } },
  directKp: { select: { leaderId: true } },
} as const;

function leadsMember(actorId: string | null | undefined, member?: AbsenceGroup): boolean {
  return (
    !!actorId &&
    (member?.pack?.leaderId === actorId ||
      (member?.pack?.kp.leaderId ?? member?.directKp?.leaderId) === actorId)
  );
}

/** Строка заявки для списков. */
export interface AbsenceRow {
  id: string;
  eventId?: string | null;
  eventName?: string | null;
  memberId: string;
  memberName: string;
  dateFrom: Date;
  dateTo: Date;
  allDay: boolean;
  reason: string;
  status: string;
  seenBy: string[];
}

/** Строка выборки заявки: с игроком, отметками и ивентом, если заявка на ивент. */
export interface AbsenceListRow {
  id: string;
  eventId?: string | null;
  event?: { startsAt: Date; endsAt: Date; name: string } | null;
  memberId: string;
  member: { nickname: string };
  dateFrom: Date;
  dateTo: Date;
  allDay?: boolean;
  reason: string;
  status: string;
  seenBy: Array<{ actorKey: string }>;
}

/** Строка списка в виде API: период и название — от ивента, если заявка на ивент. */
export function toAbsenceRow(row: AbsenceListRow): AbsenceRow {
  return {
    id: row.id,
    eventId: row.eventId ?? null,
    eventName: row.event?.name ?? null,
    memberId: row.memberId,
    memberName: row.member.nickname,
    dateFrom: row.event?.startsAt ?? row.dateFrom,
    dateTo: row.event?.endsAt ?? row.dateTo,
    allDay: row.allDay ?? false,
    reason: row.reason,
    status: row.status,
    seenBy: row.seenBy.map((s) => s.actorKey),
  };
}

/**
 * Фильтр списка заявок: свои / активные; member — только заявки игроков,
 * которыми руководит действующий (лидер пака, КП или прямой группы).
 */
export type AbsenceListWhere = {
  memberId?: string;
  status?: string;
  member?: {
    OR: Array<
      | { pack: { leaderId: string } }
      | { pack: { kp: { leaderId: string } } }
      | { pack: null; directKp: { leaderId: string } }
    >;
  };
};

/** Минимальный интерфейс БД — для юнит-тестов без Prisma. */
export interface AbsencesDb {
  member: {
    findMany(args: {
      where: { blockedAt: null };
      select: {
        id: true;
        nickname: true;
        packId: true;
        directKp: { select: { id: true; leaderId: true } };
        pack: { select: { kpId: true; leaderId: true; kp: { select: { leaderId: true } } } };
      };
    }): Promise<
      Array<{
        id: string;
        nickname: string;
        packId: string | null;
        directKp?: { id: string; leaderId: string | null } | null;
        pack: { kpId: string; leaderId: string | null; kp: { leaderId: string | null } } | null;
      }>
    >;
  };
  setting?: {
    findUnique(args: {
      where: { key: string };
      select: { value: true };
    }): Promise<{ value: unknown } | null>;
  };
  $transaction<T>(
    work: (tx: Omit<AbsencesDb, '$transaction'>) => Promise<T>,
    options: { isolationLevel: 'Serializable' },
  ): Promise<T>;
  absence: {
    findMany(args: {
      where?: AbsenceListWhere;
      orderBy: [{ dateFrom: 'desc' }, { id: 'desc' }];
      /** Страница списка (issue #389); без них — все подходящие заявки. */
      skip?: number;
      take?: number;
      include: {
        member: {
          select: { nickname: true } & typeof absenceGroupFields;
        };
        seenBy: { select: { actorKey: true } };
        event?: { select: { startsAt: true; endsAt: true; name: true } };
      };
    }): Promise<
      Array<{
        id: string;
        eventId?: string | null;
        event?: { startsAt: Date; endsAt: Date; name: string } | null;
        memberId: string;
        dateFrom: Date;
        dateTo: Date;
        eligibleFrom?: Date | null;
        allDay?: boolean;
        reason: string;
        status: string;
        member: { nickname: string } & AbsenceGroup;
        seenBy: Array<{ actorKey: string }>;
      }>
    >;
    /** Общее число заявок под фильтром списка. */
    count(args: { where: AbsenceListWhere }): Promise<number>;
    findUnique(args: {
      where: { id: string };
      include?: {
        member: {
          select: typeof absenceGroupFields;
        };
      };
    }): Promise<{
      id: string;
      eventId?: string | null;
      memberId: string;
      dateFrom: Date;
      dateTo: Date;
      eligibleFrom?: Date | null;
      status: string;
      member?: AbsenceGroup;
    } | null>;
    create(args: {
      data: {
        memberId: string;
        dateFrom: Date;
        dateTo: Date;
        reason: string;
        eligibleFrom: Date;
        allDay: boolean;
      };
    }): Promise<{ id: string }>;
    update(args: { where: { id: string }; data: { status: string } }): Promise<unknown>;
  };
  absenceSeen: {
    createMany(args: {
      data: { absenceId: string; seenById: string | null; actorKey: string }[];
      skipDuplicates: true;
    }): Promise<{ count: number }>;
  };
  event: {
    findUnique(args: {
      where: { id: string };
      select: {
        startsAt: true;
        endsAt: true;
        scope?: true;
        kpId?: true;
        packId?: true;
        participation?: true;
      };
    }): Promise<
      (EventScopeInput & { startsAt: Date; endsAt: Date; participation?: string }) | null
    >;
    findMany(args: {
      where: {
        id?: string;
        startsAt?: { gte: Date; lte: Date };
        endsAt?: { gt: Date };
        status: string | { notIn: string[] };
      };
      select: { startsAt: true; endsAt?: true };
    }): Promise<Array<{ startsAt: Date; endsAt?: Date }>>;
  };
  attendance: {
    findUnique(args: {
      where: { eventId_memberId: { eventId: string; memberId: string } };
    }): Promise<{ status: string | null } | null>;
    create(args: { data: { eventId: string; memberId: string; status: string } }): Promise<unknown>;
  };
  auditLog: AuditWriter;
}

/** Действующий пользователь сессии. */
export interface AbsencesActor {
  memberId: string | null;
  isAdmin: boolean;
  rank: string | null;
}

/** Дедлайн отсутствий (из Setting, дефолт 180 сек). */
export interface AbsencesSettings {
  deadlineBeforeStartSec: number;
}

/** Часы — инъектируются для тестов. */
export type Clock = () => Date;

/**
 * Отсутствия (issue #11, план 2.3): заявка без апрува, дедлайн за 3 мин
 * до старта ивента, отмена только до начала; «Увидел» — фиксация, на
 * статус не влияет, один на человека.
 */
@Injectable()
export class AbsencesService {
  constructor(
    private readonly db: AbsencesDb,
    private readonly settings: AbsencesSettings,
    private readonly clock: Clock = () => new Date(),
  ) {}

  async candidates(actor: AbsencesActor) {
    if (!actor.memberId) return [];
    const members = await this.db.member.findMany({
      where: { blockedAt: null },
      select: {
        id: true,
        nickname: true,
        packId: true,
        directKp: { select: { id: true, leaderId: true } },
        pack: { select: { kpId: true, leaderId: true, kp: { select: { leaderId: true } } } },
      },
    });
    return members
      .filter((m) => m.id !== actor.memberId && leadsMember(actor.memberId, m))
      .map(({ id, nickname }) => ({ id, nickname }));
  }

  /** Право видеть все заявки с причинами (план 2.3). */
  private canSeeAll(actor: AbsencesActor | undefined): boolean {
    return !!actor && can({ ...actor, rank: actor.rank as never }, 'absence.see');
  }

  /**
   * Список заявок — страницей (issue #389): свои (memberId) или все
   * активные. Права применяются до среза: без absence.see в базе отбираются
   * только заявки игроков своих пака, КП или группы (то же правило, что
   * leadsMember, — проверка повторно на строках страницы). Новые сверху,
   * id в конце сортировки — порядок между страницами стабилен.
   */
  async list(
    memberId?: string | null,
    actor?: AbsencesActor,
    query: unknown = {},
  ): Promise<Page<AbsenceRow>> {
    const { limit, offset } = absencesQuerySchema.parse(query);
    // «Свои» без игрового персонажа — пусто; без права и без персонажа — тоже.
    const limited = !memberId && !!actor && !this.canSeeAll(actor);
    const leaderId = limited ? actor.memberId : null;
    if (memberId === null || (limited && !leaderId)) return { entries: [], total: 0 };
    const where = {
      status: 'ACTIVE',
      ...(memberId ? { memberId } : {}),
      ...(leaderId
        ? {
            member: {
              OR: [
                { pack: { leaderId } },
                { pack: { kp: { leaderId } } },
                { pack: null, directKp: { leaderId } },
              ],
            },
          }
        : {}),
      // форма фильтра сверяется с настоящей Prisma на этапе компиляции
    } satisfies Prisma.AbsenceWhereInput;
    const [rows, total] = await Promise.all([
      this.db.absence.findMany({
        where,
        orderBy: [{ dateFrom: 'desc' }, { id: 'desc' }],
        skip: offset,
        take: limit,
        include: {
          member: {
            select: {
              nickname: true,
              ...absenceGroupFields,
            },
          },
          seenBy: { select: { actorKey: true } },
          event: { select: { startsAt: true, endsAt: true, name: true } },
        },
      }),
      this.db.absence.count({ where }),
    ]);
    const entries = rows
      .filter((row) => !limited || leadsMember(actor!.memberId, row.member))
      .map(toAbsenceRow);
    return { entries, total };
  }

  /**
   * Подать заявку: без апрува (решение №6). Проверки: не задним числом,
   * не ближе N сек до старта пересекающих ивентов.
   */
  async create(memberId: string, body: unknown, actor: AbsencesActor): Promise<{ id: string }> {
    const input: CreateAbsenceInput = createAbsenceSchema.parse(body);
    const targetId = input.memberId ?? memberId;
    if (!actor.memberId || memberId !== actor.memberId) throw new ForbiddenException();

    // Ивенты, попадающие в период заявки, включая уже начавшиеся:
    // идущий (RUNNING) ивент тем более «меньше 3 минут до старта» —
    // план 2.3 запрещает заявку и на него. Завершённые (FINISHED/
    // CANCELLED) не блокируют: их период уже прошёл.
    const now = this.clock();
    const configured = await this.db.setting?.findUnique({
      where: { key: 'absence.deadlineBeforeStartSec' },
      select: { value: true },
    });
    const deadlineBeforeStartSec = configured
      ? parseSettingValue('absence.deadlineBeforeStartSec', configured.value)
      : this.settings.deadlineBeforeStartSec;
    const error = absenceDeadlineError(input, [], this.settings, now);
    if (error) {
      throw new ConflictException(error);
    }

    const created = await serializable(this.db, async (tx) => {
      if (targetId !== actor.memberId) {
        const candidates = await new AbsencesService(
          tx as AbsencesDb,
          this.settings,
          this.clock,
        ).candidates(actor);
        if (!candidates.some((candidate) => candidate.id === targetId))
          throw new ForbiddenException(
            'Можно оформить отсутствие только для участника своей группы',
          );
      }
      const created = await tx.absence.create({
        data: {
          memberId: targetId,
          dateFrom: input.dateFrom,
          dateTo: input.dateTo,
          reason: input.reason,
          allDay: input.allDay,
          eligibleFrom: new Date(now.getTime() + deadlineBeforeStartSec * 1000),
        },
      });
      await tx.auditLog.create({
        data: {
          actorMemberId: actor.memberId,
          actorIsAdmin: actor.isAdmin,
          action: 'ABSENCE_CREATE',
          entityType: 'Absence',
          entityId: created.id,
          comment: 'Подана заявка на отсутствие',
        },
      });
      await enqueueAbsenceNotification(tx as unknown as Prisma.TransactionClient, created.id);
      return created;
    });
    return created;
  }

  /** Отменить свою заявку: только до начала пересекающих ивентов. */
  async cancel(id: string, actor: AbsencesActor): Promise<{ ok: true }> {
    const absence = await this.mustExist(id);
    if (absence.memberId !== actor.memberId && !actor.isAdmin) {
      throw new ForbiddenException('Отменить можно только свою заявку');
    }

    const events = await this.db.event.findMany({
      where: {
        ...(absence.eventId
          ? { id: absence.eventId }
          : {
              startsAt: { gte: new Date(0), lte: absence.dateTo },
              endsAt: { gt: absence.dateFrom },
            }),
        status: { notIn: ['CANCELLED'] },
      },
      select: { startsAt: true, endsAt: true },
    });
    const period =
      absence.eventId && events[0]
        ? { dateFrom: events[0].startsAt, dateTo: events[0].startsAt }
        : absence;
    if (!canCancelAbsence(period, events, this.clock())) {
      throw new ConflictException('Ивент уже начался — заявку отменить нельзя');
    }

    await this.db.absence.update({ where: { id }, data: { status: 'CANCELLED' } });
    await this.audit(actor, 'ABSENCE_CANCEL', id, 'Заявка на отсутствие отменена');
    return { ok: true };
  }

  /**
   * «Увидел» (план 2.3): Глава/Админ; фиксация принятия к сведению,
   * на статус не влияет; один раз на человека (unique absenceId+actorKey).
   */
  async markSeen(id: string, actor: AbsencesActor): Promise<{ ok: true }> {
    const actorKey = absenceSeenActorKey(actor);
    if (!actorKey) throw new ForbiddenException('Отметка «Увидел» недоступна');
    return serializable(this.db, async (tx) => {
      const absence = await tx.absence.findUnique({
        where: { id },
        include: {
          member: {
            select: absenceGroupFields,
          },
        },
      });
      if (!absence) throw new NotFoundException('Заявка не найдена');
      if (
        !can({ ...actor, rank: actor.rank as never }, 'absence.see') &&
        !leadsMember(actor.memberId, absence.member)
      )
        throw new ForbiddenException('Отметка «Увидел» недоступна');
      const result = await tx.absenceSeen.createMany({
        data: [{ absenceId: id, seenById: actor.memberId, actorKey }],
        skipDuplicates: true,
      });
      if (result.count > 0)
        await tx.auditLog.create({
          data: {
            actorMemberId: actor.memberId,
            actorIsAdmin: actor.isAdmin,
            action: 'ABSENCE_SEEN',
            entityType: 'Absence',
            entityId: id,
            comment: 'Информация об отсутствии принята к сведению',
          },
        });
      return { ok: true as const };
    });
  }

  /**
   * Отсутствующие по ивенту: активные заявки, период которых покрывает
   * старт ивента — для карточки ивента и чек-листа РЛ (план 2.3).
   */
  async forEvent(
    eventStartsAt: Date,
    eventId?: string,
    actor?: AbsencesActor,
    eventEndsAt?: Date,
    participation?: string,
  ): Promise<
    Array<{
      id: string;
      memberId: string;
      memberName: string;
      reason: string | null;
      canMarkSeen: boolean;
      seenBy: string[];
    }>
  > {
    // Добровольный ивент (#352, решение 26): отсутствия его не покрывают.
    if (participation === 'VOLUNTARY') return [];
    // Ищем заявки, пересекающие дату ивента: dateFrom <= старт <= dateTo.
    // Prisma не умеет «поле <= значение <= поле» одним where — берём
    // заявки с dateFrom <= старт и фильтруем по dateTo в памяти.
    const candidates = await this.db.absence.findMany({
      where: { status: 'ACTIVE' },
      orderBy: [{ dateFrom: 'desc' }, { id: 'desc' }],
      include: {
        member: {
          select: {
            nickname: true,
            ...absenceGroupFields,
          },
        },
        seenBy: { select: { actorKey: true } },
      },
    });
    let invitedIds: Set<string> | null = null;
    if (eventId) {
      const event = await this.db.event.findUnique({
        where: { id: eventId },
        select: { startsAt: true, endsAt: true, scope: true, kpId: true, packId: true },
      });
      if (!event) throw new NotFoundException('Ивент не найден');
      const members = await this.db.member.findMany({
        where: { blockedAt: null },
        select: {
          id: true,
          nickname: true,
          packId: true,
          directKp: { select: { id: true, leaderId: true } },
          pack: { select: { kpId: true, leaderId: true, kp: { select: { leaderId: true } } } },
        },
      });
      invitedIds = new Set(
        members
          .filter((m) =>
            isEventInvitee(event, { ...m, kpId: m.pack?.kpId ?? m.directKp?.id ?? null }),
          )
          .map((m) => m.id),
      );
    }
    return candidates
      .filter((absence) => !invitedIds || invitedIds.has(absence.memberId))
      .filter((absence) =>
        absence.eventId
          ? absence.eventId === eventId
          : absenceCoversEvent(absence, eventStartsAt, eventEndsAt),
      )
      .map((absence) => ({
        id: absence.id,
        memberId: absence.memberId,
        memberName: absence.member.nickname,
        canMarkSeen:
          !!actor &&
          (can({ ...actor, rank: actor.rank as never }, 'absence.see') ||
            leadsMember(actor.memberId, absence.member)),
        reason:
          actor &&
          (actor.isAdmin ||
            actor.rank === 'ADMIN' ||
            actor.rank === 'GUILD_LEADER' ||
            actor.memberId === absence.memberId ||
            leadsMember(actor.memberId, absence.member))
            ? absence.reason
            : null,
        seenBy: absence.seenBy.map((s) => s.actorKey),
      }));
  }

  async forEventId(eventId: string, actor: AbsencesActor) {
    const event = await this.db.event.findUnique({
      where: { id: eventId },
      select: { startsAt: true, endsAt: true, participation: true },
    });
    if (!event) throw new NotFoundException('Ивент не найден');
    return this.forEvent(event.startsAt, eventId, actor, event.endsAt, event.participation);
  }

  /**
   * Авто-отметка при окончании рейда (план 2.3): отсутствующим по
   * уважительной ставится EXCUSED_ABSENCE — очков нет, «неявкой» не
   * считается. Вызывается из events, когда управляющий заканчивает рейд
   * кнопкой «Завершить ивент» — обязательный ивент переходит в «Подведение
   * итогов» (#399), до появления статуса переход был сразу в FINISHED.
   *
   * Не трогаем существующие отметки: игрок мог передумать, прийти и
   * отметиться кодом (PASSED) или получить ручную отметку РЛ — отсутствие
   * на дату не должно их затирать. Ставим только тем, кого ещё не отмечали.
   */
  async markExcusedAfterRaid(
    eventId: string,
    eventStartsAt: Date,
    eventEndsAt?: Date,
  ): Promise<number> {
    const absent = await this.forEvent(eventStartsAt, eventId, undefined, eventEndsAt);
    let marked = 0;
    for (const row of absent) {
      const existing = await this.db.attendance.findUnique({
        where: { eventId_memberId: { eventId, memberId: row.memberId } },
      });
      if (existing) {
        continue; // уже отмечен (чек-ин/руками) — не перезаписываем
      }
      await this.db.attendance.create({
        data: { eventId, memberId: row.memberId, status: 'EXCUSED_ABSENCE' },
      });
      marked++;
    }
    return marked;
  }

  private async mustExist(id: string) {
    const absence = await this.db.absence.findUnique({ where: { id } });
    if (!absence) {
      throw new NotFoundException('Заявка не найдена');
    }
    return absence;
  }

  private async audit(actor: AbsencesActor, action: string, entityId: string, comment: string) {
    await this.db.auditLog.create({
      data: {
        actorMemberId: actor.memberId,
        actorIsAdmin: actor.isAdmin,
        action,
        entityType: 'Absence',
        entityId,
        comment,
      },
    });
  }
}
