import { createHash } from 'node:crypto';
import { serializable } from '../prisma/serializable';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  buildEventSummary,
  applyEventSummarySchema,
  absenceCoversEvent,
  isEventInvitee,
  type ApplyEventSummaryResult,
  can,
  checkInShareAmount,
  isAcceptedCheckIn,
  summaryCheckInPhases,
  manualCheckInSchema,
  manualDkpSchema,
  type EventSummaryRow,
  type ManualCheckInInput,
  type SummaryAction,
  type ManualDkpInput,
} from '@dkp/shared';
import type { EventsActor } from '../events/events.service';
import { awardRaidLeadBonus } from '../dkp/raid-lead-bonus';

/** Минимальный интерфейс БД — для юнит-тестов без Prisma. */
export interface ConductDb {
  eventSummaryBatch: {
    findUnique(args: { where: { id: string } }): Promise<{
      eventId: string;
      actorKey: string;
      payloadHash: string;
      actionCount: number;
    } | null>;
    create(args: {
      data: {
        id: string;
        eventId: string;
        actorKey: string;
        payloadHash: string;
        actionCount: number;
      };
    }): Promise<unknown>;
  };
  absence: {
    findMany(args: {
      where: { status: 'ACTIVE' };
      select: { memberId: true; eventId: true; dateFrom: true; dateTo: true; eligibleFrom: true };
    }): Promise<
      {
        memberId: string;
        eventId: string | null;
        dateFrom: Date;
        dateTo: Date;
        eligibleFrom?: Date | null;
      }[]
    >;
    create(args: {
      data: { eventId: string; memberId: string; dateFrom: Date; dateTo: Date; reason: string };
    }): Promise<{ id: string }>;
  };

  setting: {
    findMany(args: {
      where: { key: { in: string[] } };
      select: { key: true; value: true };
    }): Promise<{ key: string; value: unknown }[]>;
  };
  $transaction<T>(
    work: (tx: Omit<ConductDb, '$transaction'>) => Promise<T>,
    options: { isolationLevel: 'Serializable'; timeout?: number },
  ): Promise<T>;
  event: {
    findUnique(args: { where: { id: string } }): Promise<{
      id: string;
      name: string;
      status: string;
      startsAt: Date;
      endsAt: Date;
      dkpReward: number;
      raidLeadId: string;
      raidLeadBonusEnabled?: boolean;
      raidLeadBonusPercent: number;
      creatorId?: string | null;
      scope?: 'GUILD' | 'KP' | 'PACK';
      packId?: string | null;
      kpId?: string | null;
      participation?: 'MANDATORY' | 'VOLUNTARY';
    } | null>;
    /** «Подвести итоги» завершает ивент (#399) — той же транзакцией, что корректировки. */
    update(args: { where: { id: string }; data: { status: string } }): Promise<unknown>;
  };
  member: {
    findMany(args?: unknown): Promise<
      Array<{
        id: string;
        nickname: string;
        packId?: string | null;
        directKpId?: string | null;
        pack?: { kpId: string } | null;
      }>
    >;
  };
  attendance: {
    findMany(args: {
      where: { eventId: string };
    }): Promise<
      Array<{ memberId: string; status: string | null; checkinStart: string; checkinEnd: string }>
    >;
    findUnique(args: {
      where: { eventId_memberId: { eventId: string; memberId: string } };
    }): Promise<{ status: string | null; checkinStart: string; checkinEnd: string } | null>;
    upsert(args: {
      where: { eventId_memberId: { eventId: string; memberId: string } };
      create: {
        eventId: string;
        memberId: string;
        status?: string | null;
        checkinStart?: string;
        checkinEnd?: string;
        manualById?: string | null;
        manualComment?: string | null;
      };
      update: Record<string, unknown>;
    }): Promise<unknown>;
  };
  dkpEntry: {
    findMany(args: { where: { eventId: string; memberId?: string } }): Promise<
      Array<{
        memberId: string;
        amount: number;
        type: string;
        eventId: string | null;
        checkinPhase?: string | null;
        comment?: string | null;
      }>
    >;
    create(args: {
      data: {
        memberId: string;
        type: string;
        amount: number;
        eventId: string;
        createdById: string | null;
        comment: string;
        checkinPhase?: 'START' | 'END';
        requestId?: string;
      };
    }): Promise<{ id: string }>;
  };
  auditLog: {
    create(args: {
      data: {
        actorMemberId: string | null;
        actorIsAdmin?: boolean;
        action: string;
        entityType: string;
        entityId: string;
        comment: string;
      };
    }): Promise<unknown>;
  };
}

type ConductEvent = NonNullable<Awaited<ReturnType<ConductDb['event']['findUnique']>>>;

/** Настройки долей чек-ина (50/50). */
export interface ConductSettings {
  startSharePct: number;
  endSharePct: number;
}

/**
 * Проведение ивента (issue #10, план 2.2 п.6): ручные отметки РЛ,
 * ручная выдача чек-ин статуса, ручные ДКП, итоговая сводка.
 * Права: Глава/Админ или РЛ ивента (механизм «РЛ ивента», план 2.6).
 */
@Injectable()
export class ConductService {
  constructor(
    private readonly db: ConductDb,
    private readonly settings: ConductSettings | ((db: ConductDb) => Promise<ConductSettings>),
  ) {}

  async manualCheckIn(
    eventId: string,
    body: unknown,
    actor: EventsActor,
    actorRank: string | null,
  ): Promise<{ ok: true }> {
    return this.transact((service) =>
      service.manualCheckInInTransaction(eventId, body, actor, actorRank),
    );
  }
  async manualDkp(
    eventId: string,
    body: unknown,
    actor: EventsActor,
    actorRank: string | null,
  ): Promise<{ id: string }> {
    return this.transact((service) =>
      service.manualDkpInTransaction(eventId, body, actor, actorRank),
    );
  }
  /**
   * «Подвести итоги» (план 2.2, решение 29): подготовленные корректировки
   * применяются одной serializable-транзакцией. Ивент в «Подведении итогов»
   * тем же запросом становится «Завершён» — с корректировками или без них
   * (пустой пакет — подтверждение итогов как есть). Сбой любой проверки или
   * записи откатывает всё: статус остаётся «Подведение итогов». У прочих
   * статусов пустой пакет ничего не делает и отклоняется; завершённый ивент
   * по-прежнему принимает поздние корректировки.
   */
  async applySummary(
    eventId: string,
    body: unknown,
    actor: EventsActor,
    actorRank: string | null,
  ): Promise<ApplyEventSummaryResult> {
    const parsed = applyEventSummarySchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException('Проверьте корректировки и обязательные комментарии');
    const input = parsed.data;
    const payloadHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const actorKey = actor.memberId ?? 'system-admin';
    return this.transact(async (service) => {
      const event = await service.assertCanConduct(eventId, actor, actorRank, true);
      const existing = await service.db.eventSummaryBatch.findUnique({
        where: { id: input.requestId },
      });
      if (existing) {
        if (
          existing.eventId !== eventId ||
          existing.actorKey !== actorKey ||
          existing.payloadHash !== payloadHash
        )
          throw new ConflictException(
            'Идентификатор запроса уже использован для других корректировок',
          );
        return { ok: true, applied: existing.actionCount, repeated: true, finished: false };
      }
      if (event.status === 'CANCELLED') throw new ConflictException('Ивент отменён');
      // Подтверждение без корректировок имеет смысл только там, где оно
      // завершает ивент; статус перечитан в транзакции, поэтому второй из двух
      // управляющих, сведших итоги одновременно, после повтора увидит уже
      // завершённый ивент.
      const finishing = event.status === 'FINALIZING';
      if (input.actions.length === 0 && !finishing) {
        throw new ConflictException(
          event.status === 'FINISHED'
            ? 'Итоги уже подведены'
            : 'Без корректировок итоги подводят у ивента в подведении итогов',
        );
      }
      // Участники корректировок проверяются по текущему составу ивента.
      if (input.actions.length > 0) {
        const roster = new Set((await service.checklist(eventId)).map((row) => row.memberId));
        if (input.actions.some((action) => !roster.has(action.memberId)))
          throw new BadRequestException('Участник не входит в приглашённый состав ивента');
      }
      const worker = new ConductService(
        service.db,
        typeof service.settings === 'function'
          ? await service.settings(service.db)
          : service.settings,
      );
      for (const action of input.actions) {
        if (action.kind === 'CHECKIN') {
          for (const phase of summaryCheckInPhases(action.phase)) {
            await worker.manualCheckInInTransaction(
              eventId,
              { ...action, phase },
              actor,
              actorRank,
              event,
              action.phase === 'BOTH',
            );
          }
        } else if (action.kind === 'DKP')
          await worker.manualDkpInTransaction(
            eventId,
            { ...action, type: action.amount > 0 ? 'MANUAL_EARN' : 'ADJUSTMENT' },
            actor,
            actorRank,
            event,
          );
        else if (action.kind === 'REVOKE_CHECKIN')
          await worker.revokeCheckIn(event, action, actor, input.requestId);
        else {
          const absence = await service.db.absence.create({
            data: {
              eventId,
              memberId: action.memberId,
              dateFrom: event.startsAt,
              dateTo: event.endsAt,
              reason: action.reason,
            },
          });
          await service.db.auditLog.create({
            data: {
              actorMemberId: actor.memberId,
              actorIsAdmin: actor.isAdmin,
              action: 'ABSENCE_CREATE',
              entityType: 'Absence',
              entityId: absence.id,
              comment: `Уважительная причина по итогам ивента «${event.name || eventId}»: ${action.reason}`,
            },
          });
        }
      }
      await service.db.eventSummaryBatch.create({
        data: {
          id: input.requestId,
          eventId,
          actorKey,
          payloadHash,
          actionCount: input.actions.length,
        },
      });
      // Итоги подведены — ивент завершён (решение 29): вместе с корректировками
      // и квитанцией, поэтому после сбоя ивент остаётся в «Подведении итогов».
      if (finishing) {
        await service.db.event.update({ where: { id: eventId }, data: { status: 'FINISHED' } });
        await service.audit(actor, 'EVENT_STATUS_CHANGE', eventId, 'Статус FINALIZING → FINISHED');
      }
      await service.audit(
        actor,
        'EVENT_SUMMARY_APPLY',
        eventId,
        input.actions.length > 0
          ? `Применён пакет итогов. Корректировок: ${input.actions.length}`
          : 'Итоги подведены без корректировок',
      );
      return { ok: true, applied: input.actions.length, repeated: false, finished: finishing };
    }, 30_000);
  }

  private transact<T>(
    work: (service: ConductService) => Promise<T>,
    timeoutMs?: number,
  ): Promise<T> {
    return serializable(
      this.db,
      (tx) =>
        work(
          new ConductService(
            { ...tx, $transaction: this.db.$transaction.bind(this.db) },
            this.settings,
          ),
        ),
      true,
      timeoutMs,
    );
  }

  /** Чек-лист ивента: все члены + их отметки + отсутствующие. */
  async checklistForActor(
    eventId: string,
    actor: EventsActor,
    actorRank: string | null,
  ): Promise<EventSummaryRow[]> {
    await this.assertCanConduct(eventId, actor, actorRank, true);
    return this.checklist(eventId);
  }

  async checklist(eventId: string): Promise<EventSummaryRow[]> {
    const event = await this.mustGetEvent(eventId);
    const [members, attendance, entries, absences] = await Promise.all([
      // Заблокированные скрыты из чек-листа ивента (issue #149).
      this.db.member.findMany({
        where: { blockedAt: null },
        select: {
          id: true,
          nickname: true,
          packId: true,
          directKpId: true,
          pack: { select: { kpId: true } },
        },
      }),
      this.db.attendance.findMany({ where: { eventId } }),
      this.db.dkpEntry.findMany({ where: { eventId } }),
      this.db.absence.findMany({
        where: { status: 'ACTIVE' },
        select: { memberId: true, eventId: true, dateFrom: true, dateTo: true, eligibleFrom: true },
      }),
    ]);
    const invited = members.filter((m) =>
      isEventInvitee(
        { scope: event.scope ?? 'GUILD', kpId: event.kpId ?? null, packId: event.packId ?? null },
        { id: m.id, packId: m.packId ?? null, kpId: m.pack?.kpId ?? m.directKpId ?? null },
      ),
    );
    const excused = absences
      .filter((a) =>
        a.eventId ? a.eventId === eventId : absenceCoversEvent(a, event.startsAt, event.endsAt),
      )
      .map((a) => a.memberId);
    return buildEventSummary(invited, attendance, entries, event.id, excused);
  }

  /**
   * Ручная выдача чек-ин статуса (MANUAL, план 2.2): тем, кто не отметился
   * сам. Начисляет ту же долю фазы (50/50), что и верный код, но без
   * перезаписи PASSED/FAILED и без повторного начисления.
   */
  private async manualCheckInInTransaction(
    eventId: string,
    body: unknown,
    actor: EventsActor,
    actorRank: string | null,
    verifiedEvent?: ConductEvent,
    skipAccepted = false,
  ): Promise<{ ok: true }> {
    const parsed = manualCheckInSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Проверьте поля и обязательный комментарий');
    const input: ManualCheckInInput = parsed.data;
    const event = verifiedEvent ?? (await this.assertCanConduct(eventId, actor, actorRank));
    if (!verifiedEvent) await this.assertInvited(event, input.memberId);

    const existing = await this.db.attendance.findUnique({
      where: { eventId_memberId: { eventId, memberId: input.memberId } },
    });
    const priorStatus = existing
      ? input.phase === 'START'
        ? existing.checkinStart
        : existing.checkinEnd
      : 'PENDING';
    if (priorStatus === 'PASSED' || priorStatus === 'MANUAL') {
      if (skipAccepted) return { ok: true };
      throw new ConflictException('Участник уже отмечен по этой фазе');
    }

    await this.db.attendance.upsert({
      where: { eventId_memberId: { eventId, memberId: input.memberId } },
      create: {
        eventId,
        memberId: input.memberId,
        ...(input.phase === 'START' ? { checkinStart: 'MANUAL' } : { checkinEnd: 'MANUAL' }),
        manualById: actor.memberId,
        manualComment: input.comment,
      },
      update: {
        ...(input.phase === 'START' ? { checkinStart: 'MANUAL' } : { checkinEnd: 'MANUAL' }),
        manualById: actor.memberId,
        manualComment: input.comment,
      },
    });

    const amount = checkInShareAmount(
      event.dkpReward,
      input.phase,
      typeof this.settings === 'function' ? await this.settings(this.db) : this.settings,
    );
    // Нулевая доля (напр. плата 1 при 50/50) — отметку ставим, запись на 0
    // в журнал не пишем (аудит F01).
    if (amount > 0) {
      await this.db.dkpEntry.create({
        data: {
          memberId: input.memberId,
          type: 'CHECKIN_EARN',
          amount,
          eventId,
          checkinPhase: input.phase,
          createdById: actor.memberId,
          comment: `Ручной чек-ин (${input.phase === 'START' ? 'старт' : 'финал'}). ${input.comment}`,
        },
      });
      if (event.raidLeadBonusEnabled && event.raidLeadId === input.memberId) {
        await awardRaidLeadBonus(
          this.db.dkpEntry,
          eventId,
          input.memberId,
          event.raidLeadBonusPercent,
        );
      }
    }
    await this.audit(
      actor,
      'MANUAL_CHECKIN',
      `${eventId}:${input.memberId}`,
      `Ручная отметка ${input.phase === 'START' ? 'старта' : 'финала'}${
        amount > 0 ? ` (+${amount} ДКП)` : ' (доля платы — 0 ДКП)'
      }. ${input.comment}`,
    );
    return { ok: true };
  }

  private async revokeCheckIn(
    event: ConductEvent,
    action: Extract<SummaryAction, { kind: 'REVOKE_CHECKIN' }>,
    actor: EventsActor,
    requestId: string,
  ) {
    const { memberId, phase, comment } = action;
    const where = { eventId_memberId: { eventId: event.id, memberId } };
    const current = await this.db.attendance.findUnique({ where });
    const field = phase === 'START' ? 'checkinStart' : 'checkinEnd';
    if (!current || !isAcceptedCheckIn(current[field])) return;

    await this.db.attendance.upsert({
      where,
      create: { eventId: event.id, memberId, [field]: 'REVOKED' },
      update: { [field]: 'REVOKED' },
    });
    const label = phase === 'START' ? 'старт' : 'финал';
    const entries = await this.db.dkpEntry.findMany({ where: { eventId: event.id, memberId } });
    const amount = entries.reduce((sum, entry) => {
      if (entry.memberId !== memberId) return sum;
      if (entry.checkinPhase === phase && ['CHECKIN_EARN', 'ADJUSTMENT'].includes(entry.type))
        return sum + entry.amount;
      // Начисления до появления checkinPhase содержат фазу в системном комментарии.
      if (
        entry.type === 'CHECKIN_EARN' &&
        !entry.checkinPhase &&
        (entry.comment?.startsWith(`Чек-ин ${label}:`) ||
          entry.comment?.startsWith(`Ручной чек-ин (${label}).`))
      )
        return sum + entry.amount;
      return sum;
    }, 0);
    if (amount > 0) {
      await this.db.dkpEntry.create({
        data: {
          memberId,
          eventId: event.id,
          type: 'ADJUSTMENT',
          amount: -amount,
          checkinPhase: phase,
          requestId: `checkin-reversal:${requestId}:${memberId}:${phase}`,
          createdById: actor.memberId,
          comment: `Снятие отметки (${label}). ${comment}`,
        },
      });
    }
    if (event.raidLeadBonusEnabled && event.raidLeadId === memberId) {
      await awardRaidLeadBonus(this.db.dkpEntry, event.id, memberId, event.raidLeadBonusPercent, {
        actorMemberId: actor.memberId,
        comment,
      });
    }
    await this.audit(
      actor,
      'CHECKIN_REVOKED',
      `${event.id}:${memberId}`,
      `Снята отметка (${label}). ${comment}`,
    );
  }

  /** Ручное начисление/корректировка ДКП (журнал append-only). */
  private async manualDkpInTransaction(
    eventId: string,
    body: unknown,
    actor: EventsActor,
    actorRank: string | null,
    verifiedEvent?: ConductEvent,
  ): Promise<{ id: string }> {
    const parsed = manualDkpSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Проверьте поля и обязательный комментарий');
    const input: ManualDkpInput = parsed.data;
    if (!verifiedEvent) {
      const event = await this.assertCanConduct(eventId, actor, actorRank);
      await this.assertInvited(event, input.memberId);
    }

    const created = await this.db.dkpEntry.create({
      data: {
        memberId: input.memberId,
        type: input.type,
        amount: input.amount,
        eventId,
        createdById: actor.memberId,
        comment: input.comment,
      },
    });
    await this.audit(
      actor,
      'MANUAL_DKP',
      created.id,
      `${input.type} ${input.amount > 0 ? '+' : ''}${input.amount} ДКП. ${input.comment}`,
    );
    return created;
  }

  private async assertInvited(event: ConductEvent, memberId: string) {
    const members = await this.db.member.findMany({
      where: { id: memberId, blockedAt: null },
      include: { pack: true },
    });
    const member = members.find((m) => m.id === memberId);
    if (
      !member ||
      !isEventInvitee(
        { scope: event.scope ?? 'GUILD', kpId: event.kpId ?? null, packId: event.packId ?? null },
        {
          id: member.id,
          packId: member.packId ?? null,
          kpId: member.pack?.kpId ?? member.directKpId ?? null,
        },
      )
    )
      throw new ForbiddenException('Участник не входит в приглашённый состав ивента');
  }

  private async assertCanConduct(
    eventId: string,
    actor: EventsActor,
    actorRank: string | null,
    allowReceiptRead = false,
  ) {
    const event = await this.mustGetEvent(eventId);
    // Добровольный ивент (#352, решение 26): проведения нет — ни отметок,
    // ни ручных ДКП, ни итогов; состав смотрят в записях набора (#353).
    if (event.participation === 'VOLUNTARY')
      throw new ConflictException('Добровольный ивент не проводится');
    const allowed = can(
      { rank: actorRank as never, isAdmin: actor.isAdmin, memberId: actor.memberId },
      'events.conduct',
      event,
    );
    if (!allowed) {
      throw new ForbiddenException('Проведение — Главе, Админу и РЛ ивента');
    }
    if (event.status === 'CANCELLED' && !allowReceiptRead) {
      throw new ConflictException('Ивент отменён');
    }
    return event;
  }

  private async mustGetEvent(eventId: string) {
    const event = await this.db.event.findUnique({ where: { id: eventId } });
    if (!event) {
      throw new NotFoundException('Ивент не найден');
    }
    return event;
  }

  private async audit(actor: EventsActor, action: string, entityId: string, comment: string) {
    await this.db.auditLog.create({
      data: {
        actorMemberId: actor.memberId,
        actorIsAdmin: actor.isAdmin,
        action,
        entityType: 'Event',
        entityId,
        comment,
      },
    });
  }
}
