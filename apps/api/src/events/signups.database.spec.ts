import { ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { EventsService, type EventsDb, type EventsActor } from './events.service';

const url = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

/**
 * Набор добровольного ивента (#353) на настоящем PostgreSQL: уникальность
 * пары (ивент, игрок) и конкуренция за последнее место под serializable.
 */
suite('Записи добровольного ивента: настоящие транзакции PostgreSQL', () => {
  let db: PrismaClient;
  let service: EventsService;
  let typeId: string;
  const memberIds: string[] = [];
  const actorOf = (memberId: string): EventsActor => ({
    memberId,
    isAdmin: false,
    rank: 'MEMBER',
  });

  const createMember = async () => {
    const member = await db.member.create({
      data: { nickname: 'signup-' + randomUUID().slice(0, 10) },
    });
    memberIds.push(member.id);
    return member.id;
  };

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.pathname.endsWith('_test'))
      throw new Error('Только локальная *_test');
    db = new PrismaClient({ datasourceUrl: url });
    service = new EventsService(db as unknown as EventsDb);
    typeId = (await db.eventType.create({ data: { name: 'signup-' + randomUUID() } })).id;
  });

  beforeEach(async () => {
    await db.eventSignup.deleteMany({ where: { event: { eventTypeId: typeId } } });
    await db.event.deleteMany({ where: { eventTypeId: typeId } });
    await db.auditLog.deleteMany({ where: { actorMemberId: { in: memberIds } } });
  });

  afterAll(async () => {
    if (!db) return;
    await db.auditLog.deleteMany({ where: { actorMemberId: { in: memberIds } } });
    await db.eventSignup.deleteMany({ where: { event: { eventTypeId: typeId } } });
    await db.event.deleteMany({ where: { eventTypeId: typeId } });
    await db.eventType.delete({ where: { id: typeId } });
    await db.member.deleteMany({ where: { id: { in: memberIds } } });
    await db.$disconnect();
  });

  /** Добровольный ивент с лимитом мест; создатель — его организатор. */
  const createVoluntary = async (signupLimit: number) => {
    const organizerId = await createMember();
    const created = await service.create(
      {
        name: 'Тренировка пака',
        eventTypeId: typeId,
        mode: 'PVE',
        participation: 'VOLUNTARY',
        signupLimit,
        startsAt: '2026-12-10T17:00:00Z',
        endsAt: '2026-12-10T19:00:00Z',
      },
      actorOf(organizerId),
    );
    return { eventId: created.id, organizerId };
  };

  it('пара (ивент, игрок) уникальна: прямой повтор падает, повтор заявки — 409', async () => {
    const { eventId } = await createVoluntary(5);
    const playerId = await createMember();
    await service.signup(eventId, actorOf(playerId));

    await expect(
      db.eventSignup.create({ data: { eventId, memberId: playerId, createdById: null } }),
    ).rejects.toThrow();
    await expect(service.signup(eventId, actorOf(playerId))).rejects.toThrow(ConflictException);
    expect(await db.eventSignup.count({ where: { eventId } })).toBe(1);
  });

  it('гонка за последнее место: место получает один запрос, второй видит 409', async () => {
    const { eventId } = await createVoluntary(1);
    const firstId = await createMember();
    const secondId = await createMember();

    const results = await Promise.allSettled([
      service.signup(eventId, actorOf(firstId)),
      service.signup(eventId, actorOf(secondId)),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
    expect((rejected[0] as PromiseRejectedResult).reason.message).toMatch(/Места закончились/);
    expect(await db.eventSignup.count({ where: { eventId } })).toBe(1);
  });

  it('самозапись и ручное добавление делят один лимит мест', async () => {
    const { eventId, organizerId } = await createVoluntary(2);
    const playerId = await createMember();
    const otherId = await createMember();

    await service.signup(eventId, actorOf(playerId));
    await service.addSignup(eventId, { memberId: otherId }, actorOf(organizerId));

    const thirdId = await createMember();
    await expect(service.signup(eventId, actorOf(thirdId))).rejects.toThrow(/Места закончились/);
    expect(await db.eventSignup.count({ where: { eventId } })).toBe(2);
    const added = await db.eventSignup.findFirstOrThrow({
      where: { eventId, memberId: otherId },
    });
    expect(added.createdById).toBe(organizerId);
    expect(
      await db.auditLog.count({ where: { entityId: eventId, action: 'EVENT_SIGNUP_ADD' } }),
    ).toBe(1);
  });
});
