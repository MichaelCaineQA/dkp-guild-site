import type { PermissionActor } from '@dkp/shared';
import type { AuditService } from '../audit/audit.service';
import type { AuctionsService } from '../auctions/auctions.service';
import { DashboardService, type DashboardDb } from './dashboard.service';

/** Заявка — как отдаёт include { member, seenBy, event }. */
interface StoredAbsence {
  id: string;
  eventId: string | null;
  event: { startsAt: Date; endsAt: Date; name: string } | null;
  memberId: string;
  member: { nickname: string };
  dateFrom: Date;
  dateTo: Date;
  allDay: boolean;
  reason: string;
  status: string;
  seenBy: Array<{ actorKey: string }>;
}

const findAbsences = jest.fn(async () => [] as StoredAbsence[]);
const service = new DashboardService(
  { absence: { findMany: findAbsences } } as unknown as DashboardDb,
  {} as unknown as AuditService,
  {} as unknown as AuctionsService,
);
const actor: PermissionActor = { memberId: 'me', rank: 'MEMBER', isAdmin: false };
const now = new Date('2026-11-07T20:30:00Z');

beforeEach(() => {
  findAbsences.mockReset().mockResolvedValue([]);
});

describe('Виджет «Мои отсутствия» дашборда (issue #389)', () => {
  it('без привязанного Member — пустой список, без запроса к БД', async () => {
    const admin = { ...actor, memberId: null, rank: null, isAdmin: true };
    expect(await service.absences(admin, now)).toEqual([]);
    expect(findAbsences).not.toHaveBeenCalled();
  });

  it('отбор и срез — в базе: только свои активные и не закончившиеся, по началу, до трёх', async () => {
    await service.absences(actor, now);
    expect(findAbsences).toHaveBeenCalledWith({
      where: {
        memberId: 'me',
        status: 'ACTIVE',
        // заявка на ивент считается закончившейся вместе с ивентом
        OR: [{ event: { endsAt: { gte: now } } }, { eventId: null, dateTo: { gte: now } }],
      },
      orderBy: [{ dateFrom: 'asc' }, { id: 'asc' }],
      take: 3,
      include: {
        member: { select: { nickname: true } },
        seenBy: { select: { actorKey: true } },
        event: { select: { startsAt: true, endsAt: true, name: true } },
      },
    });
  });

  it('строки — в виде списков отсутствий: период и название заявки на ивент — от ивента', async () => {
    const startsAt = new Date('2026-11-10T18:00:00Z');
    const endsAt = new Date('2026-11-10T19:00:00Z');
    findAbsences.mockResolvedValue([
      {
        id: 'own',
        eventId: null,
        event: null,
        memberId: 'me',
        member: { nickname: 'Игрок' },
        dateFrom: new Date('2026-11-08T10:00:00Z'),
        dateTo: new Date('2026-11-08T12:00:00Z'),
        allDay: false,
        reason: 'Отпуск',
        status: 'ACTIVE',
        seenBy: [],
      },
      {
        id: 'bound',
        eventId: 'event-1',
        // ивент перенесли: в заявке остался прежний период
        event: { startsAt, endsAt, name: 'Поход' },
        memberId: 'me',
        member: { nickname: 'Игрок' },
        dateFrom: new Date('2026-11-09T18:00:00Z'),
        dateTo: new Date('2026-11-09T19:00:00Z'),
        allDay: true,
        reason: 'Не успеваю',
        status: 'ACTIVE',
        seenBy: [{ actorKey: 'leader' }],
      },
    ]);
    expect(await service.absences(actor, now)).toEqual([
      {
        id: 'own',
        eventId: null,
        eventName: null,
        memberId: 'me',
        memberName: 'Игрок',
        dateFrom: new Date('2026-11-08T10:00:00Z'),
        dateTo: new Date('2026-11-08T12:00:00Z'),
        allDay: false,
        reason: 'Отпуск',
        status: 'ACTIVE',
        seenBy: [],
      },
      {
        id: 'bound',
        eventId: 'event-1',
        eventName: 'Поход',
        memberId: 'me',
        memberName: 'Игрок',
        dateFrom: startsAt,
        dateTo: endsAt,
        allDay: true,
        reason: 'Не успеваю',
        status: 'ACTIVE',
        seenBy: ['leader'],
      },
    ]);
  });
});
