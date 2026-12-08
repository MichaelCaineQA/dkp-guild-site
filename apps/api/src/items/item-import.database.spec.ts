import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PrismaClient, type Item } from '@prisma/client';
import { AuctionsService, type AuctionsDb } from '../auctions/auctions.service';

const databaseUrl = process.env.ONBOARDING_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;
const api = resolve(__dirname, '../..');
const importMigration = '20261207000000_item_game_import';
const legacyName = 'МЕЧ  ЧЕТЫРЕХ ЗВЕЗД Каланты';
const officerFields = {
  id: 'legacy-item',
  name: legacyName,
  rarity: 'Эпический 3',
  targetRoles: ['TANK'],
  defaultStartPrice: 125,
};

suite('Импорт игрового каталога на существующей PostgreSQL', () => {
  const schema = 'item_import_' + randomUUID().replaceAll('-', '');
  let scratch: string | undefined;
  let db: PrismaClient | undefined;
  let beforeImport: Item;
  let firstImport: Item[];
  let secondImport: Item[];
  let lotItemId: string;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.pathname.endsWith('_test')) {
      throw new Error('Только локальная *_test');
    }
    url.searchParams.set('schema', schema);
    const datasourceUrl = url.toString();
    db = new PrismaClient({ datasourceUrl });
    const run = (args: string[]) =>
      execFileSync(process.execPath, args, {
        cwd: api,
        env: { ...process.env, DATABASE_URL: datasourceUrl },
        encoding: 'utf8',
        timeout: 120_000,
      });
    const migrate = (schemaPath: string) =>
      run([require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', schemaPath]);

    scratch = mkdtempSync(join(tmpdir(), 'dkp-item-import-'));
    const migrations = join(api, 'prisma', 'migrations');
    cpSync(join(api, 'prisma', 'schema.prisma'), join(scratch, 'schema.prisma'));
    cpSync(migrations, join(scratch, 'migrations'), {
      recursive: true,
      filter: (path) => path !== join(migrations, importMigration),
    });
    migrate(join(scratch, 'schema.prisma'));
    await db.$executeRaw`
      INSERT INTO "Item" ("id", "name", "rarity", "slot", "targetRoles", "defaultStartPrice")
      VALUES ('legacy-item', ${legacyName}, 'Эпический 3', 'Кольцо',
              ARRAY['TANK']::"ItemTargetRole"[], 125), ('manual-item', 'Ручной предмет теста',
              NULL, NULL, ARRAY['ALL']::"ItemTargetRole"[], NULL)
    `;
    await db.lootDrop.create({ data: { id: 'legacy-drop', itemId: 'legacy-item' } });
    await db.auction.create({
      data: { id: 'legacy-lot', lootDropId: 'legacy-drop', status: 'CANCELLED', durationSec: 60 },
    });

    migrate(join(api, 'prisma', 'schema.prisma'));
    beforeImport = await db.item.findUniqueOrThrow({ where: { id: 'legacy-item' } });
    const runImport = () =>
      run(['-r', require.resolve('ts-node/register'), 'prisma/seed-items.ts']);
    runImport();
    firstImport = await db.item.findMany({ orderBy: { id: 'asc' } });
    const lot = await db.auction.findUniqueOrThrow({
      where: { id: 'legacy-lot' },
      include: { lootDrop: true },
    });
    lotItemId = lot.lootDrop.itemId;
    runImport();
    secondImport = await db.item.findMany({ orderBy: { id: 'asc' } });
  }, 300_000);

  afterAll(async () => {
    try {
      await db?.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await db?.$disconnect();
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('миграция сохраняет офицерские данные и оставляет новые поля пустыми', () => {
    expect(beforeImport).toMatchObject({
      ...officerFields,
      slot: 'Кольцо',
      tier: null,
      iconPath: null,
      tlStats: null,
    });
  });

  it('импорт сопоставляет название без учёта регистра, пробелов и ё, сохраняя связь лота', () => {
    expect(lotItemId).toBe('legacy-item');
    expect(firstImport.find((item) => item.id === lotItemId)).toMatchObject({
      ...officerFields,
      slot: 'Оружие',
      isArchboss: true,
      tier: 'T1',
      iconPath: '/tl-icons/Equip/Weapon/IT_P_Sword_10002.webp',
      tlStats: { baseStats: { attack_power_main_hand: 70 } },
    });
    expect(firstImport.find((item) => item.name === 'Меч четырёх звёзд Каланты')).toBeUndefined();
  });

  it('новый предмет получает игровые поля и офицерские значения по умолчанию', () => {
    expect(firstImport.find((item) => item.name === 'Амулет Бездны')).toMatchObject({
      rarity: 'Эпический 1',
      slot: 'Браслет',
      targetRoles: ['ALL'],
      defaultStartPrice: null,
      tier: 'T1',
    });
  });

  it('ручной предмет без совпадения сохраняет пустые игровые поля', () => {
    expect(firstImport.find((item) => item.id === 'manual-item')).toMatchObject({
      name: 'Ручной предмет теста',
      tier: null,
      iconPath: null,
      tlStats: null,
    });
  });

  it('импортированный предмет низкой редкости нельзя выставить из хранилища', async () => {
    const item = await db!.item.findFirstOrThrow({ where: { rarity: 'Необычный' } });
    const service = new AuctionsService(db as unknown as AuctionsDb);

    await expect(
      service.createLot(
        {
          itemId: item.id,
          startPrice: 120,
          step: 5,
          timerKind: 'OPENING',
          durationValue: 2,
          durationUnit: 'DAYS',
          antiSnipeSec: 600,
        },
        { memberId: null, isAdmin: true },
      ),
    ).rejects.toThrow('Предмет этой редкости нельзя выставить на аукцион');
  });

  it('повторный импорт оставляет все 1101 уникальных игровых предмета и ручной предмет без изменений', () => {
    expect(firstImport).toHaveLength(1102);
    expect(secondImport).toEqual(firstImport);
  });
});
