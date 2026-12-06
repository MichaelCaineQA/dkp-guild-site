import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { ConductService, type ConductDb } from './conduct.service';
const url = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
suite('Итоги ивента: PostgreSQL, атомарный пакет и повтор запроса', () => {
  let db: PrismaClient;
  let service: ConductService;
  let eventId: string;
  let memberId: string;
  let otherId: string;
  let rlId: string;
  const start = new Date('2027-05-01T17:00:00Z');
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.pathname.endsWith('_test'))
      throw new Error('Только локальная *_test');
    db = new PrismaClient({ datasourceUrl: url });
  });
  beforeEach(async () => {
    const suffix = randomUUID().slice(0, 10);
    rlId = (await db.member.create({ data: { nickname: 'summary-rl-' + suffix } })).id;
    memberId = (await db.member.create({ data: { nickname: 'summary-player-' + suffix } })).id;
    otherId = (await db.member.create({ data: { nickname: 'summary-other-' + suffix } })).id;
    const type = await db.eventType.create({ data: { name: 'summary-' + suffix } });
    eventId = (
      await db.event.create({
        data: {
          name: 'Итоги',
          eventTypeId: type.id,
          raidLeadId: rlId,
          mode: 'PVE',
          startsAt: start,
          endsAt: new Date(+start + 3600000),
          status: 'FINISHED',
          dkpReward: 10,
        },
      })
    ).id;
    service = new ConductService(db as unknown as ConductDb, {
      startSharePct: 50,
      endSharePct: 50,
    });
  });
  // Эфемерная *_test: ledger и его FK-фикстуры не удаляем и не переписываем.
  afterAll(async () => {
    await db?.$disconnect();
  });
  const actor = () => ({ memberId: rlId, isAdmin: false });
  const bonus = () => ({ kind: 'DKP', memberId, amount: 7, comment: 'Помощь рейду' });
  const apply = (body: unknown) => service.applySummary(eventId, body, actor(), 'MEMBER');
  it('два одновременных запроса одного пакета дают одну выдачу и одну квитанцию', async () => {
    const requestId = randomUUID();
    const body = { requestId, actions: [bonus()] };
    const results = await Promise.all([apply(body), apply(body)]);
    expect(results.filter((r) => r.repeated)).toHaveLength(1);
    expect(await db.eventSummaryBatch.count({ where: { id: requestId } })).toBe(1);
    expect((await db.dkpEntry.findMany({ where: { eventId } })).map((e) => e.amount)).toEqual([7]);
    expect(
      await db.auditLog.count({ where: { entityId: eventId, action: 'EVENT_SUMMARY_APPLY' } }),
    ).toBe(1);
    await expect(apply({ ...body, actions: [{ ...bonus(), amount: 8 }] })).rejects.toThrow(
      ConflictException,
    );
  });
  it('отмена после применения не мешает получить прежнюю квитанцию, но запрещает новый пакет', async () => {
    const requestId = randomUUID();
    const body = { requestId, actions: [bonus()] };
    await apply(body);
    await db.event.update({ where: { id: eventId }, data: { status: 'CANCELLED' } });
    expect((await apply(body)).repeated).toBe(true);
    await expect(apply({ ...body, requestId: randomUUID() })).rejects.toThrow(ConflictException);
    expect(await db.dkpEntry.count({ where: { eventId } })).toBe(1);
  });
  it('сохраняет оба кода, отсутствие, ручные ДКП и все записи аудита одним пакетом', async () => {
    const previous = await db.dkpEntry.create({
      data: { eventId, memberId, type: 'ADJUSTMENT', amount: -2, comment: 'Предыдущая коррекция' },
    });
    await apply({
      requestId: randomUUID(),
      actions: [
        { kind: 'CHECKIN', memberId, phase: 'BOTH', comment: 'Был от начала до конца' },
        { kind: 'EXCUSE', memberId: otherId, reason: 'Работа' },
        bonus(),
      ],
    });
    const rows = await service.checklist(eventId);
    expect(rows.find((r) => r.memberId === memberId)).toMatchObject({
      attendanceStatus: 'PRESENT',
      dkpEarned: 15,
    });
    expect(rows.find((r) => r.memberId === otherId)).toMatchObject({
      attendanceStatus: 'EXCUSED_ABSENCE',
      dkpEarned: 0,
    });
    expect(await db.dkpEntry.findUnique({ where: { id: previous.id } })).toEqual(previous);
    expect(await db.absence.count({ where: { eventId, memberId: otherId } })).toBe(1);
    expect(
      await db.auditLog.count({ where: { entityId: eventId, action: 'EVENT_SUMMARY_APPLY' } }),
    ).toBe(1);
  });
  it('оба кода добавляют только недостающую фазу; повтор пакета не начисляет её снова', async () => {
    await service.manualCheckIn(
      eventId,
      { memberId, phase: 'START', comment: 'Был в начале' },
      actor(),
      'MEMBER',
    );
    const body = {
      requestId: randomUUID(),
      actions: [{ kind: 'CHECKIN', memberId, phase: 'BOTH', comment: 'Был весь рейд' }],
    };
    await apply(body);
    expect((await apply(body)).repeated).toBe(true);
    expect(
      await db.dkpEntry.findMany({
        where: { eventId, memberId },
        select: { checkinPhase: true, amount: true },
        orderBy: { checkinPhase: 'asc' },
      }),
    ).toEqual([
      { checkinPhase: 'START', amount: 5 },
      { checkinPhase: 'END', amount: 5 },
    ]);
  });
  it('снимает старый чек-ин и уменьшает бонус РЛ один раз без перезаписи начислений', async () => {
    await db.event.update({
      where: { id: eventId },
      data: { raidLeadBonusEnabled: true, raidLeadBonusPercent: 20 },
    });
    await db.attendance.create({
      data: {
        eventId,
        memberId: rlId,
        checkinStart: 'PASSED',
        checkinEnd: 'MANUAL',
        status: 'NO_SHOW',
      },
    });
    const original = await db.dkpEntry.create({
      data: {
        eventId,
        memberId: rlId,
        type: 'CHECKIN_EARN',
        amount: 3,
        comment: 'Чек-ин старт: код верный',
      },
    });
    await db.dkpEntry.createMany({
      data: [
        { eventId, memberId: rlId, type: 'CHECKIN_EARN', amount: 5, checkinPhase: 'END' },
        { eventId, memberId: rlId, type: 'RAID_LEAD_BONUS', amount: 2 },
      ],
    });
    const body = {
      requestId: randomUUID(),
      actions: [
        { kind: 'REVOKE_CHECKIN', memberId: rlId, phase: 'START', comment: 'Не был в начале' },
      ],
    };
    await apply(body);
    expect((await apply(body)).repeated).toBe(true);
    await apply({ ...body, requestId: randomUUID() });
    expect(await db.dkpEntry.findUnique({ where: { id: original.id } })).toEqual(original);
    expect(
      await db.dkpEntry.findMany({
        where: { eventId, memberId: rlId, amount: { lt: 0 } },
        select: { type: true, amount: true },
        orderBy: { amount: 'asc' },
      }),
    ).toEqual([
      { type: 'ADJUSTMENT', amount: -3 },
      { type: 'RAID_LEAD_BONUS', amount: -1 },
    ]);
    expect((await service.checklist(eventId)).find((r) => r.memberId === rlId)).toMatchObject({
      checkinStart: 'REVOKED',
      attendanceStatus: 'LATE',
      dkpEarned: 6,
    });
    expect(
      await db.auditLog.count({
        where: { action: 'CHECKIN_REVOKED', entityId: `${eventId}:${rlId}` },
      }),
    ).toBe(1);
  });
  it('поздний конфликт откатывает весь пакет, исходный ledger остаётся неизменным', async () => {
    const previous = await db.dkpEntry.create({
      data: {
        eventId,
        memberId,
        type: 'CHECKIN_EARN',
        amount: 5,
        comment: 'Самостоятельный старт',
      },
    });
    await db.attendance.create({ data: { eventId, memberId, checkinStart: 'PASSED' } });
    const requestId = randomUUID();
    await expect(
      apply({
        requestId,
        actions: [
          bonus(),
          { kind: 'EXCUSE', memberId: otherId, reason: 'Работа' },
          { kind: 'CHECKIN', memberId, phase: 'START', comment: 'Повторная отметка' },
        ],
      }),
    ).rejects.toThrow(ConflictException);
    expect(await db.dkpEntry.findMany({ where: { eventId } })).toEqual([previous]);
    expect(await db.absence.count({ where: { eventId } })).toBe(0);
    expect(await db.eventSummaryBatch.count({ where: { id: requestId } })).toBe(0);
    expect(await db.auditLog.count({ where: { actorMemberId: rlId } })).toBe(0);
  });
  it('ошибка итогового аудита откатывает также квитанцию и начисление', async () => {
    const broken = new Proxy(db, {
      get(target, prop) {
        if (prop === '$transaction')
          return (
            work: (tx: unknown) => Promise<unknown>,
            options: { isolationLevel: Prisma.TransactionIsolationLevel },
          ) =>
            target.$transaction(
              (tx) =>
                work(
                  new Proxy(tx, {
                    get(t, key) {
                      if (key === 'auditLog')
                        return {
                          create: async (args: { data: { action: string } }) => {
                            if (args.data.action === 'EVENT_SUMMARY_APPLY')
                              throw new Error('summary audit failure');
                            return tx.auditLog.create(
                              args as Parameters<typeof tx.auditLog.create>[0],
                            );
                          },
                        };
                      return Reflect.get(t, key);
                    },
                  }),
                ),
              options,
            );
        return Reflect.get(target, prop);
      },
    });
    const requestId = randomUUID();
    await expect(
      new ConductService(broken as unknown as ConductDb, {
        startSharePct: 50,
        endSharePct: 50,
      }).applySummary(eventId, { requestId, actions: [bonus()] }, actor(), 'MEMBER'),
    ).rejects.toThrow('summary audit failure');
    expect(await db.dkpEntry.count({ where: { eventId } })).toBe(0);
    expect(await db.eventSummaryBatch.count({ where: { id: requestId } })).toBe(0);
    expect(await db.auditLog.count({ where: { actorMemberId: rlId } })).toBe(0);
  });
  it('чек-лист и пакет используют состав пака и не читают GS', async () => {
    const guild = await db.guild.create({
      data: { name: 'summary-' + randomUUID(), gameTimeAnchor: start },
    });
    const kp = await db.kP.create({ data: { name: 'КП', guildId: guild.id } });
    const pack = await db.pack.create({ data: { name: 'Пак', kpId: kp.id } });
    await db.member.update({ where: { id: memberId }, data: { packId: pack.id } });
    await db.event.update({ where: { id: eventId }, data: { scope: 'PACK', packId: pack.id } });
    expect((await service.checklist(eventId)).map((r) => r.memberId)).toEqual([memberId]);
    await expect(
      apply({ requestId: randomUUID(), actions: [{ ...bonus(), memberId: otherId }] }),
    ).rejects.toThrow('Участник не входит');
    await apply({ requestId: randomUUID(), actions: [bonus()] });
    expect(await db.dkpEntry.count({ where: { eventId, memberId } })).toBe(1);
  });
  it('резервный админ корректирует завершённый ивент; отменённый закрыт', async () => {
    await service.applySummary(
      eventId,
      { requestId: randomUUID(), actions: [bonus()] },
      { memberId: null, isAdmin: true },
      null,
    );
    expect((await db.dkpEntry.findFirstOrThrow({ where: { eventId } })).createdById).toBeNull();
    await db.event.update({ where: { id: eventId }, data: { status: 'CANCELLED' } });
    await expect(apply({ requestId: randomUUID(), actions: [bonus()] })).rejects.toThrow(
      ConflictException,
    );
    expect(await db.dkpEntry.count({ where: { eventId } })).toBe(1);
  });

  describe('«Подвести итоги» завершает ивент в «Подведении итогов» (#399, решение 29)', () => {
    const shares = { startSharePct: 50, endSharePct: 50 };
    /** Рейд окончен кнопкой «Завершить ивент», итоги ждут управляющего. */
    const pending = () =>
      db.event.update({ where: { id: eventId }, data: { status: 'FINALIZING' } });
    const status = () =>
      db.event.findUniqueOrThrow({ where: { id: eventId }, select: { status: true } });
    const statusChanges = () =>
      db.auditLog.count({ where: { entityId: eventId, action: 'EVENT_STATUS_CHANGE' } });

    it('без корректировок — подтверждает итоги как есть; повтор — квитанция, второй пустой запрос — 409', async () => {
      await pending();
      const requestId = randomUUID();
      expect(await apply({ requestId, actions: [] })).toEqual({
        ok: true,
        applied: 0,
        repeated: false,
        finished: true,
      });
      expect(await status()).toEqual({ status: 'FINISHED' });
      expect(await db.dkpEntry.count({ where: { eventId } })).toBe(0);
      const audit = await db.auditLog.findMany({
        where: { entityId: eventId },
        select: { action: true },
      });
      expect(audit.map((row) => row.action).sort()).toEqual([
        'EVENT_STATUS_CHANGE',
        'EVENT_SUMMARY_APPLY',
      ]);
      expect((await apply({ requestId, actions: [] })).repeated).toBe(true);
      expect(await statusChanges()).toBe(1);
      await expect(apply({ requestId: randomUUID(), actions: [] })).rejects.toThrow(
        'Итоги уже подведены',
      );
    });

    it('пакет с корректировками завершает ивент тем же запросом; поздние корректировки статус не трогают', async () => {
      await pending();
      expect(await apply({ requestId: randomUUID(), actions: [bonus()] })).toMatchObject({
        applied: 1,
        finished: true,
      });
      expect(await status()).toEqual({ status: 'FINISHED' });
      expect(await apply({ requestId: randomUUID(), actions: [bonus()] })).toMatchObject({
        applied: 1,
        finished: false,
      });
      expect(await status()).toEqual({ status: 'FINISHED' });
      expect(await db.dkpEntry.count({ where: { eventId } })).toBe(2);
      expect(await statusChanges()).toBe(1);
    });

    it('сбой записи статуса откатывает корректировки и квитанцию: ивент остаётся в «Подведении итогов»', async () => {
      await pending();
      const broken = new Proxy(db, {
        get(target, prop) {
          if (prop !== '$transaction') return Reflect.get(target, prop);
          return (
            work: (tx: unknown) => Promise<unknown>,
            options: { isolationLevel: Prisma.TransactionIsolationLevel },
          ) =>
            target.$transaction(
              (tx) =>
                work(
                  new Proxy(tx, {
                    get(t, key) {
                      if (key === 'event')
                        return new Proxy(t.event, {
                          get: (model, name) =>
                            name === 'update'
                              ? async () => {
                                  throw new Error('status write failure');
                                }
                              : Reflect.get(model, name),
                        });
                      return Reflect.get(t, key);
                    },
                  }),
                ),
              options,
            );
        },
      });
      const requestId = randomUUID();
      await expect(
        new ConductService(broken as unknown as ConductDb, shares).applySummary(
          eventId,
          { requestId, actions: [bonus()] },
          actor(),
          'MEMBER',
        ),
      ).rejects.toThrow('status write failure');
      expect(await status()).toEqual({ status: 'FINALIZING' });
      expect(await db.dkpEntry.count({ where: { eventId } })).toBe(0);
      expect(await db.eventSummaryBatch.count({ where: { id: requestId } })).toBe(0);
      expect(await db.auditLog.count({ where: { actorMemberId: rlId } })).toBe(0);
    });

    /**
     * Гонка двух управляющих: первый прочитал ивент в своей транзакции и
     * приостановился, второй за это время подвёл итоги. Возобновлённый первый
     * пишет статус по устаревшему снимку — UPDATE завершается сбоем
     * сериализации, и повтор перечитывает уже завершённый ивент.
     */
    function pausedRead(announce: () => void, resume: Promise<void>) {
      let pauses = 0;
      let attempts = 0;
      const events = (model: object) =>
        new Proxy(model, {
          get(target, prop) {
            const value = (target as Record<string, unknown>)[prop as string];
            if (typeof value !== 'function') return value;
            return async (...args: unknown[]) => {
              const result = await (value as (...inner: unknown[]) => Promise<unknown>).apply(
                target,
                args,
              );
              if (prop === 'findUnique' && pauses === 0) {
                pauses += 1;
                announce();
                await resume;
              }
              return result;
            };
          },
        });
      const bind = (source: object, name: string, tx?: object) => {
        const value = (source as Record<string, unknown>)[name];
        if (tx && name === 'event') return events(value as object);
        return typeof value === 'function' ? value.bind(source) : value;
      };
      const racing = new Proxy(db, {
        get: (target, name: string) => {
          if (name !== '$transaction') return bind(target as unknown as object, name);
          return (
            work: (tx: unknown) => Promise<unknown>,
            options: { isolationLevel: Prisma.TransactionIsolationLevel },
          ) => {
            attempts += 1;
            return target.$transaction(
              (tx) =>
                work(
                  new Proxy(tx, {
                    get: (inner, key: string) => bind(inner, key, inner),
                  }),
                ),
              options,
            );
          };
        },
      });
      return { db: racing as unknown as ConductDb, attempts: () => attempts };
    }

    // Фикстуры (memberId) создаются в beforeEach — действия собираются внутри теста.
    it.each([
      { name: 'без корректировок получает 409', corrections: false, conflict: true },
      { name: 'с корректировками применяет их как поздние', corrections: true, conflict: false },
    ])(
      'гонка: пока первый держит транзакцию, второй завершает ивент — повтор первого $name',
      async ({ corrections, conflict }) => {
        await pending();
        // Пока первый читает ивент в своей транзакции, второй успевает подвести итоги;
        // повтор первого перечитывает уже завершённый ивент.
        const slowActions = corrections ? [bonus()] : [];
        let announce!: () => void;
        const read = new Promise<void>((resolve) => {
          announce = resolve;
        });
        let release!: () => void;
        const resume = new Promise<void>((resolve) => {
          release = resolve;
        });
        const racing = pausedRead(announce, resume);
        const slow = new ConductService(racing.db, shares).applySummary(
          eventId,
          { requestId: randomUUID(), actions: slowActions },
          actor(),
          'MEMBER',
        );
        await Promise.race([read, slow]);

        expect(await apply({ requestId: randomUUID(), actions: [] })).toMatchObject({
          finished: true,
        });
        release();

        if (conflict) await expect(slow).rejects.toThrow('Итоги уже подведены');
        else expect(await slow).toMatchObject({ applied: 1, finished: false });
        expect(racing.attempts()).toBe(2); // первая попытка — сбой сериализации, повтор — по новому статусу
        expect(await status()).toEqual({ status: 'FINISHED' });
        expect(await statusChanges()).toBe(1);
        expect(await db.eventSummaryBatch.count({ where: { eventId } })).toBe(conflict ? 1 : 2);
      },
    );
  });
});
