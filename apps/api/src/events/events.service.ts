import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DEFAULT_RAID_LEAD_BONUS_PERCENT,
  can,
  canChangeEventStatus,
  canCreateEvent,
  canManageEvent,
  eventStatusTarget,
  isEventEditable,
  isVoluntaryOrganizer,
  type EventParticipation,
  type Rank,
  changeEventStatusSchema,
  createEventApiSchema,
  createEventSeriesSchema,
  eventsQuerySchema,
  formatSeriesAnnouncementRule,
  generateSeriesEvents,
  updateEventSchema,
  eventScopeSchema,
  eventSignupOpenSchema,
  addEventSignupSchema,
  type EventScopeInput,
  type EventSignupOpenInput,
  type AddEventSignupInput,
  type EventSignupRow,
  type EventSignupState,
  type ChangeEventStatusInput,
  type CreateEventApiInput,
  type CreateEventSeriesInput,
  type EventsQuery,
  type UpdateEventInput,
} from '@dkp/shared';
import type { AuditWriter } from '../members/members.service';
import { serializable } from '../prisma/serializable';
import type { Prisma } from '@prisma/client';
import type { CheckInLaunchDb } from '../checkin/launch';
import { enqueueEventAnnouncement } from '../discord-notifications/event-announcements';
import { awardRaidLeadBonus, type RaidLeadBonusLedger } from '../dkp/raid-lead-bonus';
import { EventSeriesMaterializer, SERIES_LOOKAHEAD_MS } from './event-series';

/** Строка списка/календаря. */
export interface EventRow extends EventScopeInput {
  scopeName: string;
  name: string;
  id: string;
  eventTypeId: string;
  eventTypeName: string;
  mode: string;
  participation: EventParticipation;
  status: string;
  seriesId: string | null;
  startsAt: Date;
  endsAt: Date;
  dkpReward: number;
  raidLeadId: string;
  creatorId?: string | null;
  raidLeadName: string;
  place: string | null;
  notes: string | null;
}

export interface EventDetail extends EventRow {
  signupLimit: number | null;
  signupOpen: boolean;
  /** Состояние набора (#353): только у добровольного ивента, иначе null. */
  signups: EventSignupState | null;
}

/** Строка ивента, как её отдаёт БД: без вычисляемого состояния набора. */
type StoredEvent = Omit<EventDetail, 'signups'> & {
  raidLeadBonusPercent: number;
  eventType: { name: string };
  raidLead: { nickname: string };
};

/** История чек-ина по одному ивенту либо по всем ивентам серии. */
type EventHistoryWhere = { eventId?: string; event?: { seriesId: string } };

/** Минимальный интерфейс БД — для юнит-тестов без Prisma. */
export interface EventsDb {
  eventSeries?: Prisma.TransactionClient['eventSeries'];
  kP: { findUnique(args: { where: { id: string } }): Promise<{ id: string; name: string } | null> };
  pack: {
    findUnique(args: {
      where: { id: string };
    }): Promise<{ id: string; name: string; kpId: string } | null>;
  };
  eventType: {
    findUnique(args: { where: { id: string } }): Promise<{ id: string; name: string } | null>;
  };
  member: {
    findUnique(args: { where: { id: string } }): Promise<{
      id: string;
      nickname: string;
      /** blockedAt не учитывают фейки тестов — поле опционально. */
      blockedAt?: Date | null;
    } | null>;
  };
  event: {
    findMany(args: {
      where: {
        startsAt?: { gte?: Date; lte?: Date };
        eventTypeId?: string;
        mode?: string;
        status?: { not: string };
        seriesId?: string;
      };
      orderBy: { startsAt: 'asc' };
      include: { eventType: { select: { name: true } }; raidLead: { select: { nickname: true } } };
    }): Promise<
      Array<{
        scope: EventScopeInput['scope'];
        kpId: string | null;
        packId: string | null;
        id: string;
        name: string;
        eventTypeId: string;
        mode: string;
        participation: EventParticipation;
        status: string;
        startsAt: Date;
        endsAt: Date;
        dkpReward: number;
        raidLeadId: string;
        creatorId?: string | null;
        place: string | null;
        notes: string | null;
        seriesId: string | null;
        eventType: { name: string };
        raidLead: { nickname: string };
      }>
    >;
    findUnique(args: {
      where: { id: string };
      include: { eventType: { select: { name: true } }; raidLead: { select: { nickname: true } } };
    }): Promise<StoredEvent | null>;
    create(args: {
      data: {
        id?: string;
        scope: EventScopeInput['scope'];
        kpId: string | null;
        packId: string | null;
        name: string;
        eventTypeId: string;
        mode: string;
        participation: EventParticipation;
        startsAt: Date;
        endsAt: Date;
        dkpReward: number;
        raidLeadBonusPercent: number;
        raidLeadId: string;
        creatorId?: string | null;
        place?: string | null;
        notes?: string | null;
        seriesId?: string;
        signupLimit?: number | null;
        signupOpen?: boolean;
      };
    }): Promise<{ id: string; startsAt: Date }>;
    createMany(args: {
      data: Array<Parameters<EventsDb['event']['create']>[0]['data']>;
    }): Promise<{ count: number }>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<{ id: string }>;
    updateMany(args: {
      where: { id: { in: string[] } };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: { where: { seriesId: string; status: string } }): Promise<{ count: number }>;
    delete(args: { where: { id: string } }): Promise<unknown>;
    count(args: { where: { seriesId: string; status: { not: string } } }): Promise<number>;
  };
  /** Дропы ивентов (issue #109): без лотов — каскад при удалении, с лотом — блокировка. */
  lootDrop: {
    findFirst(args: {
      where: {
        eventId?: string;
        event?: { seriesId: string };
        NOT?: { auction: null };
      };
    }): Promise<{ id: string; eventId: string } | null>;
    deleteMany(args: {
      where: { eventId?: string; event?: { seriesId: string } };
    }): Promise<{ count: number }>;
  };
  /** История чек-ина (issue #302): ивент с ней не удаляется — отмена вместо удаления. */
  checkInCode: { findFirst(args: { where: EventHistoryWhere }): Promise<{ id: string } | null> };
  attendance: { findFirst(args: { where: EventHistoryWhere }): Promise<{ id: string } | null> };
  dkpEntry: RaidLeadBonusLedger & {
    findFirst(args: { where: EventHistoryWhere }): Promise<{ id: string } | null>;
  };
  auditLog: AuditWriter;
  /** Записи набора добровольных ивентов (#353): пара (ивент, игрок) уникальна. */
  eventSignup: {
    findMany(args: {
      where: { eventId: string };
      orderBy: { createdAt: 'asc' };
      include: { member: { select: { nickname: true } } };
    }): Promise<
      Array<{
        id: string;
        memberId: string;
        createdById: string | null;
        createdAt: Date;
        member: { nickname: string };
      }>
    >;
    findFirst(args: {
      where: { eventId: string; memberId: string };
    }): Promise<{ id: string } | null>;
    count(args: { where: { eventId: string } }): Promise<number>;
    create(args: {
      data: { eventId: string; memberId: string; createdById: string | null };
    }): Promise<{ id: string }>;
    deleteMany(args: { where: { eventId: string; memberId: string } }): Promise<{ count: number }>;
  };
  $transaction<T>(work: (tx: EventsDbTx) => Promise<T>): Promise<T>;
  $transaction<T>(
    work: (tx: EventsDbTx) => Promise<T>,
    options: { isolationLevel: 'Serializable'; timeout?: number },
  ): Promise<T>;
}

type EventsDbTx = Pick<
  EventsDb,
  | 'event'
  | 'eventSeries'
  | 'lootDrop'
  | 'auditLog'
  | 'kP'
  | 'pack'
  | 'checkInCode'
  | 'attendance'
  | 'dkpEntry'
  | 'eventSignup'
>;

/** Действующий пользователь сессии — для прав и аудита. */
export interface EventsActor {
  memberId: string | null;
  isAdmin: boolean;
  rank?: Rank | null;
}

/**
 * Расписание ивентов (issue #8, план 2.1). Плата ДКП фиксируется при
 * создании и дальше неизменяема (решение гильдии №1). Редактирование —
 * офицеры+ или РЛ этого ивента (механизм «РЛ ивента» из 2.6).
 */
@Injectable()
export class EventsService {
  constructor(
    private readonly db: EventsDb,
    /** Часы — момент нажатия «Начать ивент» / «Завершить ивент», открывающий окно кода. */
    private readonly clock: () => Date = () => new Date(),
    private readonly materializer?: EventSeriesMaterializer,
  ) {}

  /** Список за период с фильтрами — календарь и «ближайшие». */
  async list(query: unknown): Promise<EventRow[]> {
    const filters: EventsQuery = eventsQuerySchema.parse(query);
    if (filters.to) {
      await this.materializer?.materialize(filters.from ?? this.clock(), filters.to);
    }
    const where: {
      startsAt?: { gte?: Date; lte?: Date };
      eventTypeId?: string;
      mode?: string;
    } = {};
    if (filters.from) {
      where.startsAt = { ...where.startsAt, gte: filters.from };
    }
    if (filters.to) {
      where.startsAt = { ...where.startsAt, lte: filters.to };
    }
    if (filters.eventTypeId) {
      where.eventTypeId = filters.eventTypeId;
    }
    if (filters.mode) {
      where.mode = filters.mode;
    }

    const events = await this.db.event.findMany({
      where,
      orderBy: { startsAt: 'asc' },
      include: {
        eventType: { select: { name: true } },
        raidLead: { select: { nickname: true } },
      },
    });
    return Promise.all(events.map((event) => this.toRow(event)));
  }

  /**
   * Карточка ивента. У добровольного (#353) добавляется состояние набора:
   * состав, число занятых мест, лимит, открытость набора и участие
   * просматривающего.
   */
  async getOne(id: string, actorMemberId: string | null = null): Promise<EventDetail> {
    const event = await this.mustExist(id);
    const detail: EventDetail = {
      ...(await this.toRow(event)),
      signupLimit: event.signupLimit,
      signupOpen: event.signupOpen,
      signups: null,
    };
    if (event.participation === 'VOLUNTARY') {
      detail.signups = await this.signupState(this.db, id, event, actorMemberId);
    }
    return detail;
  }

  /**
   * Самозапись на добровольный ивент (#353): только при открытом наборе и до
   * фактического старта (статус PLANNED). Лимит мест общий с ручным составом;
   * гонка за последнее место разрешается serializable-повтором — место
   * получает один запрос, остальные видят 409. Пара (ивент, игрок) уникальна,
   * повторная заявка второго места не занимает.
   */
  async signup(id: string, actor: EventsActor): Promise<{ ok: true }> {
    if (!actor.memberId) throw new ForbiddenException('Записаться может участник гильдии');
    await serializable(this.db, async (tx) => {
      const event = await tx.event.findUnique({
        where: { id },
        include: {
          eventType: { select: { name: true } },
          raidLead: { select: { nickname: true } },
        },
      });
      if (!event) throw new NotFoundException('Ивент не найден');
      if (event.participation !== 'VOLUNTARY')
        throw new BadRequestException('Самозапись есть только у добровольного ивента');
      if (event.status !== 'PLANNED')
        throw new ConflictException('Ивент уже начался — набор закрыт');
      if (!event.signupOpen) throw new ConflictException('Набор закрыт организатором');
      const duplicate = await tx.eventSignup.findFirst({
        where: { eventId: id, memberId: actor.memberId! },
      });
      if (duplicate) throw new ConflictException('Вы уже записаны на ивент');
      const taken = await tx.eventSignup.count({ where: { eventId: id } });
      if (event.signupLimit !== null && taken >= event.signupLimit)
        throw new ConflictException('Места закончились');
      await tx.eventSignup.create({
        data: { eventId: id, memberId: actor.memberId!, createdById: null },
      });
    });
    return { ok: true };
  }

  /**
   * Отмена своей записи (#353): до фактического старта, даже при закрытом
   * наборе. Освобождает место и не создаёт заявку на отсутствие.
   */
  async leave(id: string, actor: EventsActor): Promise<{ ok: true }> {
    if (!actor.memberId) throw new ForbiddenException('Отменить запись может участник гильдии');
    await serializable(this.db, async (tx) => {
      const event = await tx.event.findUnique({
        where: { id },
        include: {
          eventType: { select: { name: true } },
          raidLead: { select: { nickname: true } },
        },
      });
      if (!event) throw new NotFoundException('Ивент не найден');
      if (event.participation !== 'VOLUNTARY')
        throw new BadRequestException('Запись есть только у добровольного ивента');
      if (event.status !== 'PLANNED')
        throw new ConflictException('Ивент уже начался — выйти из набора нельзя');
      const removed = await tx.eventSignup.deleteMany({
        where: { eventId: id, memberId: actor.memberId! },
      });
      if (removed.count === 0) throw new NotFoundException('Запись на ивент не найдена');
    });
    return { ok: true };
  }

  /**
   * Открытие/закрытие набора организатором или офицерами (#353) — только до
   * фактического старта. Закрытый набор блокирует самозапись, но не выход.
   */
  async setSignupOpen(id: string, body: unknown, actor: EventsActor): Promise<{ ok: true }> {
    const parsed = eventSignupOpenSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Укажите состояние набора');
    const input: EventSignupOpenInput = parsed.data;
    await serializable(this.db, async (tx) => {
      const event = await tx.event.findUnique({
        where: { id },
        include: {
          eventType: { select: { name: true } },
          raidLead: { select: { nickname: true } },
        },
      });
      if (!event) throw new NotFoundException('Ивент не найден');
      if (event.participation !== 'VOLUNTARY')
        throw new BadRequestException('Набор есть только у добровольного ивента');
      if (!canManageEvent({ ...actor, rank: actor.rank ?? null }, event))
        throw new ForbiddenException('Управлять набором могут организатор и офицеры');
      if (event.status !== 'PLANNED')
        throw new ConflictException('Ивент уже начался — набор не меняется');
      await tx.event.update({ where: { id }, data: { signupOpen: input.open } });
      await this.audit(
        actor,
        'EVENT_SIGNUP_STATE',
        id,
        `Набор ${input.open ? 'открыт' : 'закрыт'}`,
        tx.auditLog,
      );
    });
    return { ok: true };
  }

  /**
   * Ручное добавление активного участника в набор (#353): организатор или
   * офицеры до завершения/отмены ивента независимо от состояния набора.
   * Делит общий лимит с самозаписью; действие пишется в аудит.
   */
  async addSignup(id: string, body: unknown, actor: EventsActor): Promise<{ ok: true }> {
    const parsed = addEventSignupSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Укажите участника');
    const input: AddEventSignupInput = parsed.data;
    const member = await this.db.member.findUnique({ where: { id: input.memberId } });
    if (!member) throw new NotFoundException('Участник не найден');
    if (member.blockedAt) throw new ConflictException('Участник покинул гильдию');
    await serializable(this.db, async (tx) => {
      const event = await tx.event.findUnique({
        where: { id },
        include: {
          eventType: { select: { name: true } },
          raidLead: { select: { nickname: true } },
        },
      });
      if (!event) throw new NotFoundException('Ивент не найден');
      if (event.participation !== 'VOLUNTARY')
        throw new BadRequestException('Набор есть только у добровольного ивента');
      if (!canManageEvent({ ...actor, rank: actor.rank ?? null }, event))
        throw new ForbiddenException('Менять состав могут организатор и офицеры');
      if (event.status === 'FINISHED' || event.status === 'CANCELLED')
        throw new ConflictException('Состав завершённого или отменённого ивента не меняется');
      const duplicate = await tx.eventSignup.findFirst({
        where: { eventId: id, memberId: input.memberId },
      });
      if (duplicate) throw new ConflictException('Участник уже записан на ивент');
      const taken = await tx.eventSignup.count({ where: { eventId: id } });
      if (event.signupLimit !== null && taken >= event.signupLimit)
        throw new ConflictException('Места закончились');
      await tx.eventSignup.create({
        data: { eventId: id, memberId: input.memberId, createdById: actor.memberId },
      });
      await this.audit(
        actor,
        'EVENT_SIGNUP_ADD',
        id,
        `Добавлен участник ${member.nickname}`,
        tx.auditLog,
      );
    });
    return { ok: true };
  }

  /**
   * Ручное удаление участника из набора (#353): организатор или офицеры до
   * завершения/отмены ивента. Освобождает место; действие пишется в аудит.
   */
  async removeSignup(id: string, memberId: string, actor: EventsActor): Promise<{ ok: true }> {
    const member = await this.db.member.findUnique({ where: { id: memberId } });
    await serializable(this.db, async (tx) => {
      const event = await tx.event.findUnique({
        where: { id },
        include: {
          eventType: { select: { name: true } },
          raidLead: { select: { nickname: true } },
        },
      });
      if (!event) throw new NotFoundException('Ивент не найден');
      if (event.participation !== 'VOLUNTARY')
        throw new BadRequestException('Набор есть только у добровольного ивента');
      if (!canManageEvent({ ...actor, rank: actor.rank ?? null }, event))
        throw new ForbiddenException('Менять состав могут организатор и офицеры');
      if (event.status === 'FINISHED' || event.status === 'CANCELLED')
        throw new ConflictException('Состав завершённого или отменённого ивента не меняется');
      const removed = await tx.eventSignup.deleteMany({ where: { eventId: id, memberId } });
      if (removed.count === 0) throw new NotFoundException('Запись участника не найдена');
      await this.audit(
        actor,
        'EVENT_SIGNUP_REMOVE',
        id,
        `Убран участник ${member?.nickname ?? memberId}`,
        tx.auditLog,
      );
    });
    return { ok: true };
  }

  /**
   * Создание ивента. Обязательный — по-прежнему events.manage (офицеры+).
   * Добровольный (#351, план 2.1) — любой активный участник или резервный админ.
   * Сервер назначает создателя РЛ, а резервный админ выбирает РЛ из состава; режим
   * фиксируется при создании. Добровольный — только единичный для всей
   * гильдии (схема отклоняет область КП/пака и плату).
   */
  async create(body: unknown, actor: EventsActor): Promise<{ id: string }> {
    const parsed = createEventApiSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException(
        'Укажите название, тип, время, а для обязательного ивента — РЛ и положительную целую плату ДКП',
      );
    const input: CreateEventApiInput = parsed.data;
    if (!canCreateEvent({ ...actor, rank: actor.rank ?? null }, input.participation)) {
      throw new ForbiddenException(
        input.participation === 'VOLUNTARY'
          ? 'Добровольный ивент создаёт активный участник гильдии или Админ'
          : 'Создавать обязательные ивенты могут Глава, Админ и Офицер',
      );
    }
    const voluntary = input.participation === 'VOLUNTARY';
    const creatorIsRaidLead = voluntary && !!actor.memberId;
    if (
      creatorIsRaidLead &&
      input.raidLeadId !== undefined &&
      input.raidLeadId !== actor.memberId
    ) {
      throw new BadRequestException('Организатор добровольного ивента — его создатель');
    }
    const raidLeadId = creatorIsRaidLead ? actor.memberId : input.raidLeadId;
    if (!raidLeadId) throw new BadRequestException('Укажите рейд-лида');
    const dkpReward = voluntary ? 0 : input.dkpReward!;
    const raidLeadBonusPercent = voluntary
      ? 0
      : (input.raidLeadBonusPercent ?? DEFAULT_RAID_LEAD_BONUS_PERCENT);
    await this.mustExistEventType(input.eventTypeId);
    const raidLead = await this.mustExistMember(raidLeadId);
    if (voluntary && !creatorIsRaidLead && raidLead.blockedAt)
      throw new ConflictException('Рейд-лид покинул гильдию');
    this.assertValidRange(input.startsAt, input.endsAt);

    return serializable(this.db, async (tx) => {
      const scope = await this.validateScope(input, tx);
      const created = await tx.event.create({
        data: {
          ...scope,
          name: input.name,
          eventTypeId: input.eventTypeId,
          mode: input.mode,
          participation: input.participation,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          dkpReward,
          raidLeadBonusPercent,
          raidLeadId,
          creatorId: actor.memberId,
          place: input.place ?? null,
          notes: input.notes ?? null,
          // Лимит набора (#353): только добровольному, схема это гарантирует.
          signupLimit: voluntary ? (input.signupLimit ?? null) : null,
          // Открытость набора при создании (#354): без поля набор открыт.
          signupOpen: voluntary ? (input.signupOpen ?? true) : true,
        },
      });
      await this.audit(
        actor,
        'EVENT_CREATE',
        created.id,
        this.describeCreated(input, dkpReward),
        tx.auditLog,
      );
      if (created.startsAt > new Date()) {
        await enqueueEventAnnouncement(
          tx as unknown as Prisma.TransactionClient,
          `event:${created.id}`,
          [created.id],
        );
      }
      return { id: created.id };
    });
  }

  /**
   * Серия по шаблону (issue #8): «вт/чт 20:00 × N недель» одним действием.
   * Все ивенты серии несут общий seriesId — удаляются тоже целиком.
   */
  async createSeries(
    body: unknown,
    actor: EventsActor,
  ): Promise<{ seriesId: string; created: number }> {
    const parsed = createEventSeriesSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Проверьте название и параметры серии');
    const input: CreateEventSeriesInput = parsed.data;
    // Серия — только обязательные ивенты (#351): схема это гарантирует,
    // поэтому плата и РЛ присутствуют.
    const raidLeadId = input.raidLeadId!;
    const dkpReward = input.dkpReward!;
    const raidLeadBonusPercent = input.raidLeadBonusPercent ?? DEFAULT_RAID_LEAD_BONUS_PERCENT;
    await this.mustExistEventType(input.eventTypeId);
    await this.mustExistMember(raidLeadId);
    this.assertValidRange(input.startsAt, input.endsAt);

    const initialThrough = new Date(+input.startsAt + SERIES_LOOKAHEAD_MS);
    let slots: ReturnType<typeof generateSeriesEvents>;
    try {
      slots = generateSeriesEvents(input, { from: input.startsAt, to: initialThrough });
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Некорректная серия');
    }
    const seriesId = `series-${randomUUID()}`;
    return serializable(this.db, async (tx) => {
      const scope = await this.validateScope(input, tx);
      const template = {
        ...scope,
        name: input.name,
        eventTypeId: input.eventTypeId,
        mode: input.mode,
        dkpReward,
        raidLeadBonusPercent,
        raidLeadId,
        creatorId: actor.memberId,
        place: input.place ?? null,
        notes: input.notes ?? null,
      };
      if (!input.until || input.until > initialThrough) {
        if (!tx.eventSeries) throw new Error('Хранилище шаблонов серии недоступно');
        await tx.eventSeries.create({
          data: {
            ...template,
            id: seriesId,
            startsAt: input.startsAt,
            endsAt: input.endsAt,
            until: input.until,
            initialThrough,
            repeat: input.repeat,
            interval: input.interval,
            monthPattern: input.monthPattern,
            offsetMinutes: input.offsetMinutes,
            weekdays: input.weekdays,
          },
        });
      }
      const rows = slots.map((slot) => ({
        ...template,
        ...slot,
        id: randomUUID(),
        seriesId,
        participation: 'MANDATORY' as const,
      }));
      const result = await tx.event.createMany({ data: rows });
      await this.audit(
        actor,
        'EVENT_SERIES_CREATE',
        seriesId,
        `Создана серия ${input.until ? `до ${input.until.toISOString()}` : 'без даты окончания'}, периодичность ${input.repeat}, интервал ${input.interval}`,
        tx.auditLog,
        'EventSeries',
      );
      await enqueueEventAnnouncement(
        tx as unknown as Prisma.TransactionClient,
        `series:${seriesId}`,
        rows.filter((row) => row.startsAt > new Date()).map((row) => row.id),
        formatSeriesAnnouncementRule(input),
      );
      return { seriesId, created: result.count };
    });
  }

  /**
   * Удаление серии целиком — только пока все ивенты PLANNED (issue #8).
   * Лоты аукциона живут независимо от ивента (план 2.4) и не удаляются —
   * серия с лотом отклоняется 409; дропы без лотов уходят каскадом (#109).
   * Серия с кодами чек-ина, отметками посещения или записями журнала ДКП
   * тоже не удаляется (#302) — её отменяют.
   *
   * Право и статусы перечитываются в транзакции (issue #312): после
   * предварительной проверки ивент могли начать или передать другому РЛ.
   * Серия не удаляется частично — не-PLANNED ивент даёт 409 до первого DELETE.
   */
  async deleteSeries(seriesId: string, actor: EventsActor): Promise<{ deleted: number }> {
    const manager = can({ ...actor, rank: actor.rank ?? null }, 'events.manage');
    if (!manager) this.assertOwnSeries(await this.seriesEvents(this.db, seriesId), actor);
    const active = await this.db.event.count({
      where: { seriesId, status: { not: 'PLANNED' } },
    });
    if (active > 0) {
      throw new ConflictException('В серии есть незапланированные ивенты — удалить нельзя');
    }
    const result = await serializable(this.db, async (tx) => {
      const current = await this.seriesEvents(tx, seriesId);
      if (!manager) {
        this.assertOwnSeries(current, actor);
        const rule = await tx.eventSeries?.findUnique({ where: { id: seriesId } });
        if (
          rule &&
          !canManageEvent(
            { ...actor, rank: actor.rank ?? null },
            { ...rule, participation: 'MANDATORY' },
          )
        )
          throw new ForbiddenException('Удалять можно только свою серию ивентов');
      }
      if (current.some((event) => event.status !== 'PLANNED')) {
        throw new ConflictException('В серии есть незапланированные ивенты — удалить нельзя');
      }
      const withLot = await tx.lootDrop.findFirst({
        where: { event: { seriesId }, NOT: { auction: null } },
      });
      if (withLot) {
        throw new ConflictException(
          'В серии есть ивенты с лотами аукциона — удалить нельзя: лоты живут независимо от ивента (раздел 2.4)',
        );
      }
      const history = await this.historyBlocker(tx, { event: { seriesId } }, 'ивенты серии');
      if (history) throw new ConflictException(history);
      const drops = await tx.lootDrop.deleteMany({ where: { event: { seriesId } } });
      await tx.eventSeries?.deleteMany({ where: { id: seriesId } });
      const events = await tx.event.deleteMany({ where: { seriesId, status: 'PLANNED' } });
      await this.audit(
        actor,
        'EVENT_SERIES_DELETE',
        seriesId,
        `Удалена серия целиком (${events.count} ивентов` +
          (drops.count > 0 ? `, каскадом удалено дропов: ${drops.count}` : '') +
          ')',
        tx.auditLog,
      );
      return events;
    });
    return { deleted: result.count };
  }

  /**
   * Удаление одиночного ивента — только PLANNED (CRUD-полнота, план 2.1).
   * Лоты аукциона живут независимо от ивента (план 2.4) и не удаляются —
   * ивент с лотом отклоняется 409; дропы без лотов финансовых данных не
   * несут и удаляются каскадом вместе с ивентом (issue #109).
   * Ивент с кодами чек-ина, отметками посещения или записями журнала ДКП
   * не удаляется (#302) — его отменяют.
   *
   * Статус и право перечитываются в транзакции (issue #312): ивент могли
   * начать (или передать другому РЛ) уже после предварительной проверки.
   * Удаление идущего ивента ломает его окно чек-ина, поэтому проверка —
   * до первого DELETE.
   */
  async deleteOne(id: string, actor: EventsActor): Promise<{ ok: true }> {
    const event = await this.mustExist(id);
    if (!canManageEvent({ ...actor, rank: actor.rank ?? null }, event)) {
      throw new ForbiddenException('Нет права на удаление ивента');
    }
    if (event.status !== 'PLANNED') {
      throw new ConflictException('Удалить можно только запланированный ивент');
    }
    await serializable(this.db, async (tx) => {
      const current = await tx.event.findUnique({
        where: { id },
        include: {
          eventType: { select: { name: true } },
          raidLead: { select: { nickname: true } },
        },
      });
      if (!current) throw new NotFoundException('Ивент не найден');
      if (!canManageEvent({ ...actor, rank: actor.rank ?? null }, current))
        throw new ForbiddenException('Нет права на удаление ивента');
      if (current.status !== 'PLANNED') {
        throw new ConflictException('Удалить можно только запланированный ивент');
      }
      // перечитываем дропы в транзакции: лот могли создать после проверки статуса
      const withLot = await tx.lootDrop.findFirst({
        where: { eventId: id, NOT: { auction: null } },
      });
      if (withLot) {
        throw new ConflictException(
          'Нельзя удалить ивент с лотами аукциона: лоты живут независимо от ивента (раздел 2.4)',
        );
      }
      const history = await this.historyBlocker(tx, { eventId: id }, 'ивент');
      if (history) throw new ConflictException(history);
      const drops = await tx.lootDrop.deleteMany({ where: { eventId: id } });
      if (current.seriesId) {
        await tx.eventSeries?.updateMany({
          where: { id: current.seriesId },
          data: { skippedIds: { push: id } },
        });
      }
      await tx.event.delete({ where: { id } });
      await this.audit(
        actor,
        'EVENT_DELETE',
        id,
        `Удалён ивент ${current.startsAt.toISOString()}` +
          (drops.count > 0 ? `, каскадом удалено дропов: ${drops.count}` : ''),
        tx.auditLog,
      );
    });
    return { ok: true };
  }

  /**
   * Редактирование: офицеры+ (проверил guard по events.manage) или РЛ
   * этого ивента — точечная проверка can() с target.raidLeadId (2.6).
   * Плата ДКП в схеме отсутствует — попытка её передать отбрасывается zod'ом.
   */
  async update(
    id: string,
    body: unknown,
    actor: EventsActor,
    actorRank: Rank | null,
  ): Promise<{ id: string }> {
    const parsed = updateEventSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Некорректные поля ивента');
    const { editScope, seriesDurationMinutes, seriesTimeShiftMinutes, ...input } = parsed.data;
    if (editScope === 'SERIES')
      return this.updateSeries(
        id,
        input,
        {
          shiftMinutes: seriesTimeShiftMinutes,
          durationMinutes: seriesDurationMinutes,
        },
        { ...actor, rank: actorRank },
      );
    const event = await this.mustExist(id);

    if (!canManageEvent({ ...actor, rank: actorRank }, event)) {
      throw new ForbiddenException('Редактировать может офицер или РЛ ивента');
    }
    if (!isEventEditable(event.status)) {
      throw new ConflictException('Оконченный или отменённый ивент доступен только для просмотра');
    }
    if (
      input.raidLeadId !== undefined &&
      input.raidLeadId !== event.raidLeadId &&
      !can({ ...actor, rank: actorRank }, 'events.manage')
    ) {
      throw new ForbiddenException('Назначать РЛ могут только Глава, Админ и Офицер');
    }

    if (input.eventTypeId) {
      await this.mustExistEventType(input.eventTypeId);
    }
    if (input.raidLeadId) {
      await this.mustExistMember(input.raidLeadId);
    }
    this.assertVoluntaryUpdate(event, input);
    const startsAt = input.startsAt ?? event.startsAt;
    const endsAt = input.endsAt ?? event.endsAt;
    this.assertValidRange(startsAt, endsAt);

    await serializable(this.db, async (tx) => {
      const current = await tx.event.findUnique({
        where: { id },
        include: {
          eventType: { select: { name: true } },
          raidLead: { select: { nickname: true } },
        },
      });
      if (!current) throw new NotFoundException('Ивент не найден');
      if (!canManageEvent({ ...actor, rank: actorRank }, current))
        throw new ForbiddenException('Нет права на редактирование');
      if (!isEventEditable(current.status))
        throw new ConflictException('Ивент доступен только для просмотра');
      this.assertVoluntaryUpdate(current, input);
      if (input.dkpReward !== undefined && current.status !== 'PLANNED')
        throw new ConflictException('Плату ДКП можно менять только до начала ивента');
      const changingRaidLead =
        input.raidLeadId !== undefined && input.raidLeadId !== current.raidLeadId;
      if (changingRaidLead && !can({ ...actor, rank: actorRank }, 'events.manage'))
        throw new ForbiddenException('Назначать РЛ могут только Глава, Админ и Офицер');
      const changingScope =
        input.scope !== undefined || input.kpId !== undefined || input.packId !== undefined;
      if (changingScope && current.status !== 'PLANNED')
        throw new ConflictException('Состав можно менять только до начала ивента');
      const scope = changingScope ? await this.validateScope({ ...current, ...input }, tx) : {};
      this.assertValidRange(input.startsAt ?? current.startsAt, input.endsAt ?? current.endsAt);
      await tx.event.update({
        where: { id },
        data: {
          ...input,
          ...scope,
        },
      });
      await this.audit(
        actor,
        'EVENT_UPDATE',
        id,
        `Изменён ивент ${current.startsAt.toISOString()}` +
          (changingScope ? `, состав ${JSON.stringify(scope)}` : '') +
          (changingRaidLead ? `, РЛ ${current.raidLeadId} → ${input.raidLeadId}` : '') +
          (input.dkpReward !== undefined && input.dkpReward !== current.dkpReward
            ? `, плата ДКП ${current.dkpReward} → ${input.dkpReward}`
            : ''),
        tx.auditLog,
      );
    });
    return { id };
  }

  private async updateSeries(
    id: string,
    input: Omit<
      UpdateEventInput,
      | 'startsAt'
      | 'endsAt'
      | 'signupLimit'
      | 'editScope'
      | 'seriesTimeShiftMinutes'
      | 'seriesDurationMinutes'
    >,
    times: { shiftMinutes?: number; durationMinutes?: number },
    actor: EventsActor,
  ): Promise<{ id: string }> {
    if (input.eventTypeId) await this.mustExistEventType(input.eventTypeId);
    if (input.raidLeadId) await this.mustExistMember(input.raidLeadId);
    await serializable(this.db, async (tx) => {
      const current = await this.mustExist(id, tx);
      if (current.status !== 'PLANNED')
        throw new ConflictException('Серия редактируется из запланированного ивента');
      const { seriesId, events, rule } = await this.managedSeries(tx, current, actor, ['PLANNED']);
      if (input.raidLeadId && !can({ ...actor, rank: actor.rank ?? null }, 'events.manage'))
        throw new ForbiddenException('Назначать РЛ могут только Глава, Админ и Офицер');
      const changingScope =
        input.scope !== undefined || input.kpId !== undefined || input.packId !== undefined;
      const scope = changingScope ? await this.validateScope({ ...current, ...input }, tx) : {};
      const shift = (times.shiftMinutes ?? 0) * 60_000;
      if (shift || times.durationMinutes !== undefined) {
        for (const event of events) {
          const startsAt = new Date(+event.startsAt + shift);
          const duration =
            times.durationMinutes === undefined
              ? +event.endsAt - +event.startsAt
              : times.durationMinutes * 60_000;
          await tx.event.update({
            where: { id: event.id },
            data: { ...input, ...scope, startsAt, endsAt: new Date(+startsAt + duration) },
          });
        }
      } else {
        await tx.event.updateMany({
          where: { id: { in: events.map((event) => event.id) } },
          data: { ...input, ...scope },
        });
      }
      if (rule) {
        await tx.eventSeries?.updateMany({
          where: { id: seriesId },
          data: {
            ...input,
            ...scope,
            timeShiftMinutes: { increment: times.shiftMinutes ?? 0 },
            durationMinutes: times.durationMinutes,
          },
        });
      }
      await this.audit(
        actor,
        'EVENT_SERIES_UPDATE',
        seriesId,
        `Изменена серия: ${events.length} запланированных ивентов` +
          (input.dkpReward !== undefined
            ? `, плата ДКП ${current.dkpReward} → ${input.dkpReward}`
            : ''),
        tx.auditLog,
        'EventSeries',
      );
    });
    return { id };
  }

  /**
   * Смена статуса кнопками (план 2.1, 2.2, решение 29): planned → running →
   * «подведение итогов» / finished, отменён — из planned и running.
   * «Начать ивент» и «Завершить ивент» (решение №23) той же транзакцией
   * открывают окно кода — статус и окно не расходятся. Статус перечитывается
   * внутри транзакции: при одновременных нажатиях двух управляющих второй
   * получает конфликт сериализации, повторяет и видит 409 — код один.
   *
   * «Завершить ивент» окончившегося рейда: обязательный ивент переходит в
   * «Подведение итогов» (FINALIZING) — итоги подведёт «Подвести итоги»
   * (conduct.service), добровольный — сразу в «Завершён». Оба окончания рейда
   * закрывают состав и параметры ивента; у обязательного включается и
   * начисляется бонус РЛ, а после коммита отсутствующим по уважительной
   * ставится авто-отметка — как до появления промежуточного статуса, когда
   * эти действия выполнялись тем же нажатием.
   */
  async changeStatus(
    id: string,
    body: unknown,
    actor: EventsActor,
  ): Promise<{ id: string; status: string }> {
    const input: ChangeEventStatusInput = changeEventStatusSchema.parse(body);
    if (input.cancelScope === 'SERIES') return this.cancelSeries(id, actor);
    const event = await this.mustExist(id);
    // Режим участия неизменяем, поэтому цель запроса известна и до транзакции.
    const target = eventStatusTarget(input.status, event.participation);
    const raidEnded = target === 'FINALIZING' || target === 'FINISHED';
    const mandatory = event.participation !== 'VOLUNTARY';

    await serializable(this.db, async (tx) => {
      const current = await tx.event.findUnique({
        where: { id },
        include: {
          eventType: { select: { name: true } },
          raidLead: { select: { nickname: true } },
        },
      });
      if (!current) throw new NotFoundException('Ивент не найден');
      this.assertStatusChange(current, input.status, actor);
      await tx.event.update({
        where: { id },
        data: {
          status: target,
          ...(raidEnded && mandatory ? { raidLeadBonusEnabled: true } : {}),
        },
      });
      if (raidEnded && mandatory) {
        await awardRaidLeadBonus(tx.dkpEntry, id, current.raidLeadId, current.raidLeadBonusPercent);
      }
      await this.audit(
        actor,
        'EVENT_STATUS_CHANGE',
        id,
        `Статус ${current.status} → ${target}`,
        tx.auditLog,
      );
      // Добровольный ивент (#351): без окон чек-ин кодов.
      const phase = !mandatory
        ? null
        : target === 'RUNNING'
          ? 'START'
          : target === 'FINALIZING'
            ? 'END'
            : null;
      if (phase && this.onEventCodeLaunch) {
        await this.onEventCodeLaunch(
          tx as unknown as CheckInLaunchDb,
          id,
          phase,
          actor,
          this.clock(),
        );
      }
    });

    // Окончание рейда: отсутствующим по уважительной — авто-отметка
    // EXCUSED_ABSENCE (план 2.3, issue #11). Хук опционален: без него
    // (старые вызовы/тесты) окончание рейда работает как раньше.
    // Добровольный ивент (#352, решение 26): отсутствий и отметок нет.
    if (raidEnded && mandatory && this.onRaidEnded) {
      const marked = await this.onRaidEnded(id, event.startsAt, event.endsAt);
      if (marked > 0) {
        await this.audit(
          actor,
          'ABSENCE_AUTO_MARK',
          id,
          `Отсутствующим по уважительной проставлен EXCUSED_ABSENCE (${marked})`,
        );
      }
    }
    return { id, status: target };
  }

  private async cancelSeries(
    id: string,
    actor: EventsActor,
  ): Promise<{ id: string; status: string }> {
    await serializable(this.db, async (tx) => {
      const current = await this.mustExist(id, tx);
      this.assertStatusChange(current, 'CANCELLED', actor);
      const { seriesId, events } = await this.managedSeries(tx, current, actor, [
        'PLANNED',
        'RUNNING',
      ]);
      await tx.eventSeries?.deleteMany({ where: { id: seriesId } });
      await tx.event.updateMany({
        where: { id: { in: events.map((event) => event.id) } },
        data: { status: 'CANCELLED' },
      });
      await this.audit(
        actor,
        'EVENT_SERIES_CANCEL',
        seriesId,
        `Отменена серия: ${events.length} ивентов`,
        tx.auditLog,
        'EventSeries',
      );
    });
    return { id, status: 'CANCELLED' };
  }

  private async managedSeries(
    tx: EventsDbTx,
    current: StoredEvent,
    actor: EventsActor,
    statuses: string[],
  ) {
    const { seriesId } = current;
    if (!seriesId) throw new BadRequestException('У ивента нет серии');
    const events = (await this.seriesEvents(tx, seriesId)).filter((event) =>
      statuses.includes(event.status),
    );
    const rule = await tx.eventSeries?.findUnique({ where: { id: seriesId } });
    const subject = { ...actor, rank: actor.rank ?? null };
    if (
      ![current, ...events].every((event) => canManageEvent(subject, event)) ||
      (rule && !canManageEvent(subject, { ...rule, participation: 'MANDATORY' }))
    ) {
      throw new ForbiddenException('У вас нет права управлять всеми ивентами серии');
    }
    return { seriesId, events, rule };
  }

  /** Право и допустимость перехода — по статусу, перечитанному в транзакции. */
  private assertStatusChange(
    event: Omit<EventDetail, 'signups'>,
    status: ChangeEventStatusInput['status'],
    actor: EventsActor,
  ): void {
    // Организатор добровольного ивента (#351) ведёт его независимо от ранга.
    const permitted =
      status === 'CANCELLED'
        ? canManageEvent({ ...actor, rank: actor.rank ?? null }, event)
        : can({ ...actor, rank: actor.rank ?? null }, 'events.conduct', event) ||
          isVoluntaryOrganizer({ ...actor, rank: actor.rank ?? null }, event);
    if (!permitted) throw new ForbiddenException('Нет права на изменение статуса ивента');

    // «Завершён» ивенту в «Подведении итогов» даёт только «Подвести итоги».
    if (event.status === 'FINALIZING' && status === 'FINISHED')
      throw new ConflictException(
        'Ивент в подведении итогов — завершите его кнопкой «Подвести итоги»',
      );
    if (!canChangeEventStatus(event.status, status, event.participation)) {
      throw new ConflictException(`Переход ${event.status} → ${status} невозможен`);
    }
  }

  /** Хук окончания рейда — ставит модуль отсутствий (issue #11): авто-отметка уважительных. */
  onRaidEnded?: (eventId: string, startsAt: Date, endsAt: Date) => Promise<number>;

  /**
   * Хук запуска кода — ставит модуль чек-ина (решение №23): «Начать ивент»
   * открывает окно стартового кода, «Завершить ивент» — финального. Работает
   * в транзакции смены статуса: без окна и статус не меняется.
   */
  onEventCodeLaunch?: (
    tx: CheckInLaunchDb,
    eventId: string,
    phase: 'START' | 'END',
    actor: EventsActor,
    now: Date,
  ) => Promise<void>;

  private async toRow(
    event: EventScopeInput & {
      name: string;
      id: string;
      eventTypeId: string;
      mode: string;
      participation: EventParticipation;
      status: string;
      seriesId: string | null;
      startsAt: Date;
      endsAt: Date;
      dkpReward: number;
      raidLeadId: string;
      creatorId?: string | null;
      place: string | null;
      notes: string | null;
      eventType: { name: string };
      raidLead: { nickname: string };
    },
  ): Promise<EventRow> {
    const scopeName =
      event.scope === 'PACK'
        ? ((await this.db.pack.findUnique({ where: { id: event.packId! } }))?.name ?? 'Пак')
        : event.scope === 'KP'
          ? ((await this.db.kP.findUnique({ where: { id: event.kpId! } }))?.name ?? 'КП')
          : 'Вся гильдия';
    return {
      scope: event.scope,
      kpId: event.kpId,
      packId: event.packId,
      scopeName,
      id: event.id,
      name: event.name,
      eventTypeId: event.eventTypeId,
      eventTypeName: event.eventType.name,
      mode: event.mode,
      participation: event.participation,
      status: event.status,
      seriesId: event.seriesId,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      dkpReward: event.dkpReward,
      raidLeadId: event.raidLeadId,
      creatorId: event.creatorId ?? null,
      raidLeadName: event.raidLead.nickname,
      place: event.place,
      notes: event.notes,
    };
  }

  private async mustExist(id: string, db: Pick<EventsDb, 'event'> = this.db): Promise<StoredEvent> {
    const event = await db.event.findUnique({
      where: { id },
      include: {
        eventType: { select: { name: true } },
        raidLead: { select: { nickname: true } },
      },
    });
    if (!event) {
      throw new NotFoundException('Ивент не найден');
    }
    return event;
  }

  /** Снимок набора добровольного ивента (#353) — состав для карточки. */
  private async signupState(
    db: Pick<EventsDb, 'eventSignup'>,
    eventId: string,
    event: { signupLimit: number | null; signupOpen: boolean },
    actorMemberId: string | null,
  ): Promise<EventSignupState> {
    const rows = await db.eventSignup.findMany({
      where: { eventId },
      orderBy: { createdAt: 'asc' },
      include: { member: { select: { nickname: true } } },
    });
    const signups: EventSignupRow[] = rows.map((row) => ({
      id: row.id,
      memberId: row.memberId,
      nickname: row.member.nickname,
      createdById: row.createdById,
      createdAt: row.createdAt.toISOString(),
    }));
    return {
      signups,
      takenCount: signups.length,
      limit: event.signupLimit,
      signupOpen: event.signupOpen,
      mySignup: actorMemberId ? signups.some((row) => row.memberId === actorMemberId) : false,
    };
  }

  /** Ивенты серии одной выборкой — для проверки права и статуса до и внутри транзакции. */
  private seriesEvents(db: Pick<EventsDbTx, 'event'>, seriesId: string) {
    return db.event.findMany({
      where: { seriesId },
      orderBy: { startsAt: 'asc' },
      include: {
        eventType: { select: { name: true } },
        raidLead: { select: { nickname: true } },
      },
    });
  }

  /** Серия, где нет ни одного ивента или есть чужой, — не «своя» (механизм РЛ, 2.6). */
  private assertOwnSeries(
    events: Awaited<ReturnType<EventsDb['event']['findMany']>>,
    actor: EventsActor,
  ): void {
    if (
      !events.length ||
      !events.every((event) => canManageEvent({ ...actor, rank: actor.rank ?? null }, event))
    ) {
      throw new ForbiddenException('Удалять можно только свою серию ивентов');
    }
  }

  private async validateScope(value: EventScopeInput, tx: EventsDbTx): Promise<EventScopeInput> {
    const input = eventScopeSchema.parse(value);
    if (input.scope === 'GUILD') {
      if (input.kpId || input.packId)
        throw new BadRequestException('Для гильдии группы не задаются');
    } else {
      if (!input.kpId || !(await tx.kP.findUnique({ where: { id: input.kpId } })))
        throw new BadRequestException('Выберите существующую КП');
      if (input.scope === 'PACK') {
        const pack = input.packId
          ? await tx.pack.findUnique({ where: { id: input.packId } })
          : null;
        if (!pack || pack.kpId !== input.kpId)
          throw new BadRequestException('Пак не принадлежит выбранной КП');
      } else if (input.packId) throw new BadRequestException('Для состава КП пак не задаётся');
    }
    return input;
  }

  /**
   * Добровольный ивент (#351): область всегда «вся гильдия», платы ДКП нет —
   * прямой PATCH не может это обойти. Режим участия в схеме редактирования
   * отсутствует: он фиксируется при создании. Лимит набора (#353) меняется
   * только у добровольного ивента — зеркало схемы создания.
   */
  private assertVoluntaryUpdate(
    event: { participation: EventParticipation },
    input: UpdateEventInput,
  ): void {
    if (event.participation !== 'VOLUNTARY') {
      if (input.signupLimit !== undefined)
        throw new BadRequestException('Лимит набора есть только у добровольного ивента');
      return;
    }
    if (input.dkpReward !== undefined)
      throw new BadRequestException('У добровольного ивента нет платы ДКП');
    if ((input.scope !== undefined && input.scope !== 'GUILD') || input.kpId || input.packId)
      throw new BadRequestException('Добровольный ивент — только для всей гильдии');
  }

  private async mustExistEventType(id: string) {
    const type = await this.db.eventType.findUnique({ where: { id } });
    if (!type) {
      throw new NotFoundException('Тип ивента не найден');
    }
  }

  private async mustExistMember(id: string) {
    const member = await this.db.member.findUnique({ where: { id } });
    if (!member) {
      throw new NotFoundException('Рейд-лид не найден среди членов гильдии');
    }
    return member;
  }

  private assertValidRange(startsAt: Date, endsAt: Date) {
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new ConflictException('Ивент должен заканчиваться позже начала');
    }
  }

  /**
   * Причина, по которой ивент (или серию) нельзя удалить из-за истории
   * чек-ина (issue #302). Коды и отметки посещения ссылаются на ивент без
   * каскада, а удаление обнулило бы ссылку журнала ДКП на событие (план 2.2:
   * запись журнала раскрывается до ивента). Вместо удаления ивент отменяют.
   *
   * Вызывается только внутри serializable-транзакции: код или отметку могут
   * записать уже после снимка попытки — тогда DELETE завершится сбоем
   * сериализации, а повтор увидит новую запись и вернёт тот же 409.
   * `target` — что отменить вместо удаления («ивент» / «ивенты серии»).
   */
  private async historyBlocker(
    tx: EventsDbTx,
    where: EventHistoryWhere,
    target: string,
  ): Promise<string | null> {
    if (await tx.checkInCode.findFirst({ where }))
      return `Чек-ин уже начался — отмените ${target} вместо удаления`;
    if (await tx.attendance.findFirst({ where }))
      return `Есть отметки посещения — отмените ${target} вместо удаления`;
    if (await tx.dkpEntry.findFirst({ where }))
      return `Есть записи журнала ДКП — отмените ${target} вместо удаления`;
    return null;
  }

  private describeCreated(input: CreateEventApiInput, dkpReward: number): string {
    const voluntary = input.participation === 'VOLUNTARY';
    return (
      `Создан ${voluntary ? 'добровольный ' : ''}ивент ${input.startsAt.toISOString()}` +
      (voluntary ? '' : `, плата ${dkpReward} ДКП`) +
      `, режим ${input.mode}`
    );
  }

  private async audit(
    actor: EventsActor,
    action: string,
    entityId: string,
    comment: string,
    writer: AuditWriter = this.db.auditLog,
    entityType = 'Event',
  ) {
    await writer.create({
      data: {
        actorMemberId: actor.memberId,
        actorIsAdmin: actor.isAdmin,
        action,
        entityType,
        entityId,
        comment,
      },
    });
  }
}
