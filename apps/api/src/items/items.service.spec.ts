import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { ItemInput } from '@dkp/shared';
import { ItemsService, type ItemsActor, type ItemsDb } from './items.service';

const ACTOR: ItemsActor = { memberId: 'm-officer', isAdmin: false };

interface Stored {
  id: string;
  name: string;
  rarity: string | null;
  slot: string | null;
  isArchboss: boolean;
  targetRoles: Array<'ALL' | 'DPS' | 'HEALER' | 'TANK'>;
  defaultStartPrice: number | null;
  _count?: { lootDrops: number };
}

function makeDb(
  seed: Array<Omit<Stored, 'isArchboss'> & { isArchboss?: boolean }> = [],
  lotsByItem: Record<string, number> = {},
) {
  const items = seed.map((item) => ({ isArchboss: false, ...item }) as Stored);
  const audit: Array<Record<string, string | null>> = [];
  // как настоящая база: поиск по части названия без учёта регистра, порядок, срез страницы
  const matched = (where: { name?: { contains: string } } | undefined) =>
    [...items]
      .filter(
        (item) =>
          !where?.name || item.name.toLowerCase().includes(where.name.contains.toLowerCase()),
      )
      .sort((a, b) => a.name.localeCompare(b.name, 'ru') || a.id.localeCompare(b.id, 'en'));
  const db: ItemsDb = {
    $transaction: async (work) => work(db),
    member: {
      count: async () => 0,
    },
    item: {
      findMany: async ({ where, skip = 0, take }) =>
        matched(where)
          .slice(skip, take === undefined ? undefined : skip + take)
          .map((item) => ({
            ...item,
            _count: { lootDrops: lotsByItem[item.id] ?? 0 },
          })),
      count: async ({ where }) => matched(where).length,
      findUnique: async ({ where }) => {
        const found = items.find((item) => item.id === where.id);
        return found ? { ...found } : null;
      },
      findFirst: async ({ where }) => items.find((item) => item.name === where.name) ?? null,
      create: async ({ data }) => {
        const created = { id: `i-${items.length + 1}`, ...(data as ItemInput) } as Stored;
        items.push(created);
        return { ...created };
      },
      update: async ({ where, data }) => {
        const found = items.find((item) => item.id === where.id)!;
        Object.assign(found, data);
        return { ...found, _count: { lootDrops: lotsByItem[where.id] ?? 0 } };
      },
      delete: async ({ where }) => {
        const index = items.findIndex((item) => item.id === where.id);
        items.splice(index, 1);
        return {};
      },
    },
    lootDrop: {
      count: async ({ where }) => lotsByItem[where.itemId] ?? 0,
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
  return { db, items, audit };
}

const INPUT = {
  name: 'Клинок рассвета',
  rarity: 'Эпический 1',
  slot: 'Оружие',
  targetRoles: ['DPS', 'TANK'],
  defaultStartPrice: 120,
};
const COMMENT = { comment: 'Исправление справочника' };

describe('ItemsService (issue #92)', () => {
  it.each(['Обычный', 'Необычный'])(
    'редкость «%s» нельзя задать при создании вручную',
    async (rarity) => {
      const { db } = makeDb([]);
      await expect(new ItemsService(db).create({ ...INPUT, rarity }, ACTOR)).rejects.toThrow(
        'Эта редкость доступна только при импорте каталога',
      );
    },
  );

  it('list возвращает предметы по алфавиту с числом лотов', async () => {
    const { db } = makeDb(
      [
        {
          id: 'i-1',
          name: 'Щит',
          rarity: null,
          slot: null,
          targetRoles: ['ALL'],
          defaultStartPrice: null,
        },
        {
          id: 'i-2',
          name: 'Меч',
          rarity: null,
          slot: null,
          targetRoles: ['DPS'],
          defaultStartPrice: 50,
        },
      ],
      { 'i-2': 3 },
    );
    const service = new ItemsService(db);

    const { entries: list, total } = await service.list();
    expect(list.map((item) => item.name)).toEqual(['Меч', 'Щит']);
    expect(total).toBe(2);
    expect(list[0]).toMatchObject({ lotsCount: 3, defaultStartPrice: 50 });
  });

  it('страница справочника: срез и общее число под поиском (#389)', async () => {
    const { db } = makeDb(
      ['Клинок', 'Клинок рассвета', 'Копьё', 'Щит', 'Меч'].map((name, index) => ({
        id: `i-${index}`,
        name,
        rarity: null,
        slot: null,
        targetRoles: ['ALL' as const],
        defaultStartPrice: null,
      })),
    );
    const service = new ItemsService(db);

    // размер страницы по умолчанию — 50: весь небольшой справочник
    const all = await service.list({});
    expect(all.total).toBe(5);
    expect(all.entries).toHaveLength(5);

    const second = await service.list({ limit: 3, offset: 3 });
    expect(second.total).toBe(5);
    expect(second.entries.map((item) => item.name)).toEqual(['Меч', 'Щит']);
    // одинаковый порядок на обеих страницах — строки не дублируются
    expect(all.entries.slice(3).map((item) => item.id)).toEqual(
      second.entries.map((item) => item.id),
    );

    // поиск — часть названия без учёта регистра; пустой поиск — весь список
    const found = await service.list({ q: 'КЛИ' });
    expect(found.total).toBe(2);
    expect(found.entries.map((item) => item.name)).toEqual(['Клинок', 'Клинок рассвета']);
    expect((await service.list({ q: '   ' })).total).toBe(5);
    expect((await service.list({ q: 'нет такого' })).entries).toEqual([]);
  });

  it('некорректные параметры страницы отклоняются до базы', async () => {
    const service = new ItemsService(makeDb().db);
    await expect(service.list({ limit: 999 })).rejects.toThrow();
    await expect(service.list({ q: 'x'.repeat(81) })).rejects.toThrow();
  });

  it('полный список для форм выбора: только поля выбора, весь справочник (#389)', async () => {
    const { db } = makeDb(
      Array.from({ length: 60 }, (_, index) => ({
        id: `i-${index}`,
        name: `Предмет ${String(index).padStart(2, '0')}`,
        rarity: index === 0 ? 'Легендарный' : null,
        slot: null,
        isArchboss: index === 1,
        targetRoles: ['ALL' as const],
        defaultStartPrice: 100,
      })),
      { 'i-0': 4 },
    );
    const options = await new ItemsService(db).options();
    expect(options).toHaveLength(60);
    expect(options[0]).toEqual({
      id: 'i-0',
      name: 'Предмет 00',
      rarity: 'Легендарный',
      isArchboss: false,
      iconPath: null,
    });
    expect(options[1]!.isArchboss).toBe(true);
    // без числа лотов и стартовой цены — формам выбора они не нужны
    expect(options[0]).not.toHaveProperty('lotsCount');
    expect(options[0]).not.toHaveProperty('defaultStartPrice');
  });

  it('создаёт предмет и пишет аудит', async () => {
    const { db, audit } = makeDb();
    const service = new ItemsService(db);

    const created = await service.create(INPUT, ACTOR);
    expect(created).toMatchObject({ name: 'Клинок рассвета', targetRoles: ['DPS', 'TANK'] });
    expect(audit[0]).toMatchObject({
      action: 'ITEM_CREATE',
      entityType: 'Item',
      entityId: created.id,
      actorMemberId: 'm-officer',
    });
  });

  it('сохраняет отметку «Архибосс» предмета (#208)', async () => {
    const { db } = makeDb();
    const service = new ItemsService(db);

    const created = await service.create(
      { ...INPUT, name: 'Боевой клинок Тевента', isArchboss: false },
      ACTOR,
    );
    expect(created.isArchboss).toBe(true);
    expect((await service.list()).entries.find((item) => item.id === created.id)?.isArchboss).toBe(
      true,
    );

    await service.update(created.id, { ...INPUT, ...COMMENT, isArchboss: true }, ACTOR);
    expect((await service.list()).entries.find((item) => item.id === created.id)?.isArchboss).toBe(
      false,
    );
  });

  it('дубликат названия — 409', async () => {
    const { db } = makeDb([
      {
        id: 'i-1',
        name: 'Меч',
        rarity: null,
        slot: null,
        targetRoles: ['ALL'],
        defaultStartPrice: null,
      },
    ]);
    const service = new ItemsService(db);

    await expect(service.create({ ...INPUT, name: 'Меч' }, ACTOR)).rejects.toThrow(
      ConflictException,
    );
  });

  it('невалидный ввод — 400, аудита нет', async () => {
    const { db, audit } = makeDb();
    const service = new ItemsService(db);

    await expect(service.create({ name: '', targetRoles: ['ALL'] }, ACTOR)).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.create({ name: 'Меч', targetRoles: [] }, ACTOR)).rejects.toThrow(
      BadRequestException,
    );
    expect(audit).toHaveLength(0);
  });

  it('обновляет предмет и пишет аудит с переходом названия', async () => {
    const { db, audit } = makeDb([
      {
        id: 'i-1',
        name: 'Меч',
        rarity: null,
        slot: null,
        targetRoles: ['ALL'],
        defaultStartPrice: null,
      },
    ]);
    const service = new ItemsService(db);

    const updated = await service.update('i-1', { ...INPUT, ...COMMENT, name: 'Меч героя' }, ACTOR);
    expect(updated.name).toBe('Меч героя');
    expect(audit[0]).toMatchObject({ action: 'ITEM_UPDATE' });
    expect(audit[0]!.comment).toContain('«Меч» → «Меч героя»');
    expect(audit[0]!.comment).toContain(COMMENT.comment);
  });

  it('переименование в занятое название — 409', async () => {
    const { db } = makeDb([
      {
        id: 'i-1',
        name: 'Меч',
        rarity: null,
        slot: null,
        targetRoles: ['ALL'],
        defaultStartPrice: null,
      },
      {
        id: 'i-2',
        name: 'Щит',
        rarity: null,
        slot: null,
        targetRoles: ['ALL'],
        defaultStartPrice: null,
      },
    ]);
    const service = new ItemsService(db);

    await expect(
      service.update('i-1', { ...INPUT, ...COMMENT, name: 'Щит' }, ACTOR),
    ).rejects.toThrow(ConflictException);
  });

  it('неизвестный предмет — 404', async () => {
    const { db } = makeDb();
    const service = new ItemsService(db);

    await expect(service.update('i-x', { ...INPUT, ...COMMENT }, ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.remove('i-x', COMMENT, ACTOR)).rejects.toThrow(NotFoundException);
  });

  it('удаляет свободный предмет с аудитом', async () => {
    const { db, items, audit } = makeDb([
      {
        id: 'i-1',
        name: 'Меч',
        rarity: null,
        slot: null,
        targetRoles: ['ALL'],
        defaultStartPrice: null,
      },
    ]);
    const service = new ItemsService(db);

    await expect(service.remove('i-1', COMMENT, ACTOR)).resolves.toEqual({ ok: true });
    expect(items).toHaveLength(0);
    expect(audit[0]).toMatchObject({ action: 'ITEM_DELETE', entityType: 'Item' });
    expect(audit[0]!.comment).toContain(COMMENT.comment);
  });

  it('занятый лотами предмет не удаляется — история лотов сохраняется', async () => {
    const { db, items } = makeDb(
      [
        {
          id: 'i-1',
          name: 'Меч',
          rarity: null,
          slot: null,
          targetRoles: ['ALL'],
          defaultStartPrice: null,
        },
      ],
      { 'i-1': 2 },
    );
    const service = new ItemsService(db);

    await expect(service.remove('i-1', COMMENT, ACTOR)).rejects.toThrow(ConflictException);
    expect(items).toHaveLength(1);
  });
});
