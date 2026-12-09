import 'reflect-metadata';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient, type Rank } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { ItemsController } from './items.controller';
import { ItemsService, type ItemsDb } from './items.service';

const databaseUrl = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;
const reason = { comment: 'Исправление справочника' };

suite('Справочник предметов: маршруты и PostgreSQL', () => {
  let db: PrismaClient;
  let service: ItemsService;
  let app: INestApplication;
  let url: string;
  let memberId: string;
  let itemId: string;
  let itemName: string;
  let rank: Rank;

  beforeAll(async () => {
    const parsed = new URL(databaseUrl!);
    if (
      !['localhost', '127.0.0.1'].includes(parsed.hostname) ||
      !parsed.pathname.endsWith('_test')
    ) {
      throw new Error('Только локальная *_test');
    }
    db = new PrismaClient({ datasourceUrl: databaseUrl });
    service = new ItemsService(db as unknown as ItemsDb);
    ({ id: memberId } = await db.member.create({ data: { nickname: `items-${randomUUID()}` } }));

    @Module({
      controllers: [ItemsController],
      providers: [{ provide: ItemsService, useValue: service }],
    })
    class ItemsTestModule {}

    app = await NestFactory.create(ItemsTestModule, { logger: false });
    app.use((req: Request, _res: Response, next: NextFunction) => {
      Object.assign(req, {
        session: { user: { memberId, rank, isAdmin: false, blocked: false } },
      });
      next();
    });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  beforeEach(async () => {
    rank = 'OFFICER';
    itemName = `items-${randomUUID()}`;
    ({ id: itemId } = await db.item.create({ data: { name: itemName, targetRoles: ['DPS'] } }));
  });

  afterEach(async () => {
    if (!itemId) return;
    await db.auditLog.deleteMany({ where: { entityType: 'Item', entityId: itemId } });
    await db.auction.deleteMany({ where: { lootDrop: { itemId } } });
    await db.lootDrop.deleteMany({ where: { itemId } });
    await db.item.deleteMany({ where: { id: itemId } });
  });

  afterAll(async () => {
    await app?.close();
    if (!db) return;
    if (memberId) await db.member.delete({ where: { id: memberId } });
    await db.$disconnect();
  });

  const request = (method: 'PUT' | 'DELETE', body: unknown) =>
    fetch(`${url}/items/${itemId}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  const edit = (fields: Record<string, unknown> = {}) =>
    request('PUT', { name: itemName, targetRoles: ['ALL'], ...reason, ...fields });

  it.each<Rank>(['GUILD_LEADER', 'ADMIN', 'OFFICER'])(
    'разрешает рангу %s обновлять и удалять предмет',
    async (allowedRank) => {
      rank = allowedRank;

      expect((await edit({ rarity: null, slot: null })).status).toBe(200);
      expect((await request('DELETE', reason)).status).toBe(200);
    },
  );

  it('отклоняет прямые запросы рядового на изменение и удаление', async () => {
    rank = 'MEMBER';

    expect((await edit()).status).toBe(403);
    expect((await request('DELETE', reason)).status).toBe(403);
  });

  it('отклоняет изменение и удаление без причины', async () => {
    expect((await edit({ comment: '  ' })).status).toBe(400);
    expect((await request('DELETE', {})).status).toBe(400);
  });

  it('применяет фильтры справочника до пагинации и подсчёта общего числа', async () => {
    const fixtures = [
      {
        name: `${itemName} A`,
        slot: 'Оружие',
        rarity: 'Эпический 2',
        isArchboss: true,
        targetRoles: ['DPS', 'TANK'] as const,
      },
      {
        name: `${itemName} B`,
        slot: 'WEAPON',
        rarity: 'Эпический 2',
        isArchboss: true,
        targetRoles: ['TANK'] as const,
      },
      {
        name: `${itemName} C`,
        slot: 'Оружие',
        rarity: 'Эпический 2',
        isArchboss: false,
        targetRoles: ['TANK'] as const,
      },
      {
        name: `${itemName} D`,
        slot: 'Кольцо',
        rarity: 'Эпический 2',
        isArchboss: true,
        targetRoles: ['TANK'] as const,
      },
      {
        name: `${itemName} E`,
        slot: 'Оружие',
        rarity: 'Эпический 1',
        isArchboss: true,
        targetRoles: ['TANK'] as const,
      },
      {
        name: `${itemName} F`,
        slot: 'Оружие',
        rarity: 'Эпический 2',
        isArchboss: true,
        targetRoles: ['ALL'] as const,
      },
    ];
    await db.item.createMany({
      data: fixtures.map((item) => ({ ...item, targetRoles: [...item.targetRoles] })),
    });
    try {
      const filters = {
        q: itemName.toUpperCase(),
        rarity: 'Эпический 2',
        slot: 'Оружие',
        isArchboss: 'true',
        targetRole: 'TANK',
        limit: '1',
        offset: '1',
      };
      const response = await fetch(`${url}/items?${new URLSearchParams(filters)}`);

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        total: 2,
        entries: [{ name: `${itemName} B` }],
      });

      const regular = await service.list({ ...filters, isArchboss: 'false', offset: '0' });
      expect(regular).toMatchObject({ total: 1, entries: [{ name: `${itemName} C` }] });
    } finally {
      await db.item.deleteMany({ where: { name: { startsWith: `${itemName} ` } } });
    }
  });

  it('сохраняет выбор в профиле и параметры торгов при изменении предмета с лотом', async () => {
    await db.member.update({ where: { id: memberId }, data: { preferredItemId: itemId } });
    const drop = await db.lootDrop.create({ data: { itemId } });
    const lot = await db.auction.create({
      data: { lootDropId: drop.id, durationSec: 60, targetRoles: ['DPS'], startPrice: 12 },
    });

    const response = await edit({ defaultStartPrice: 77, isArchboss: true });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ lotsCount: 1, defaultStartPrice: 77 });
    expect(await db.member.findUnique({ where: { id: memberId } })).toMatchObject({
      preferredItemId: itemId,
    });
    expect(await db.auction.findUnique({ where: { id: lot.id } })).toMatchObject({
      status: 'OPEN',
      targetRoles: ['DPS'],
      startPrice: 12,
    });
  });

  it('отклоняет удаление предмета со связанным дропом', async () => {
    const drop = await db.lootDrop.create({ data: { itemId } });

    expect((await request('DELETE', reason)).status).toBe(409);
    expect(await db.lootDrop.findUnique({ where: { id: drop.id } })).toMatchObject({ itemId });
  });

  it.each(['preferredItemId', 'preferredArchbossItemId'] as const)(
    'очищает %s при подтверждённом удалении',
    async (field) => {
      if (field === 'preferredArchbossItemId') {
        await db.item.update({ where: { id: itemId }, data: { isArchboss: true } });
      }
      await db.member.update({ where: { id: memberId }, data: { [field]: itemId } });

      expect((await request('DELETE', reason)).status).toBe(200);
      expect(await db.member.findUnique({ where: { id: memberId } })).toMatchObject({
        [field]: null,
      });
      expect(await db.item.findUnique({ where: { id: itemId } })).toBeNull();
    },
  );

  it('откатывает удаление и связанные изменения профиля, если аудит не записался', async () => {
    await db.member.update({ where: { id: memberId }, data: { preferredItemId: itemId } });

    await expect(
      service.remove(itemId, reason, { memberId: 'missing-member', isAdmin: false }),
    ).rejects.toMatchObject({ code: 'P2003' });

    expect(await db.member.findUnique({ where: { id: memberId } })).toMatchObject({
      preferredItemId: itemId,
    });
  });
});
