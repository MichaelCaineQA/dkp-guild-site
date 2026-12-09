import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PrismaClient, type Item } from '@prisma/client';
import { groupTlSeedItems, normalizeTlName, type TlSeedItem } from '@dkp/shared';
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

/** Пара выгрузки issue #427: действующая запись и её копия из t3-beta. */
const wandSourceId = 'wand_aa_t3_boss_001';
const wandName = 'Лучезарный жезл Камнелома';
const wandBetaName = 'Сияющий скипетр Камнелома-9';
/** Игровые поля действующей версии: у копии из t3-beta другой перк. */
const wandGameFields = {
  slot: 'Оружие',
  tier: 'T3',
  iconPath: '/tl-icons/T3/launch/wand_aa_t3_boss_001.png',
  isArchboss: false,
  tlStats: { specialPerk: { name: 'Звёздная стена Камнелома' }, extraStats: { Int: 2 } },
};

interface LegacyItem {
  id: string;
  name: string;
  rarity: string | null;
  slot: string | null;
  roles: string[];
  price: number | null;
}

interface ImportRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface Scratch {
  schema: string;
  dir: string;
  db: PrismaClient;
  /** Импорт из репозитория: код выхода и вывод — о дублях сид сообщает через них. */
  runImport(): ImportRun;
}

/**
 * Схема существующей установки: миграции до импорта каталога, предметы,
 * заведённые офицерами, затем миграция игровых полей.
 */
async function createScratch(legacyItems: readonly LegacyItem[]): Promise<Scratch> {
  const url = new URL(databaseUrl!);
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.pathname.endsWith('_test')) {
    throw new Error('Только локальная *_test');
  }
  const schema = 'item_import_' + randomUUID().replaceAll('-', '');
  url.searchParams.set('schema', schema);
  const datasourceUrl = url.toString();
  const runNode = (args: string[], stdin: 'ignore' | 'pipe') =>
    spawnSync(process.execPath, args, {
      cwd: api,
      env: { ...process.env, DATABASE_URL: datasourceUrl },
      encoding: 'utf8',
      timeout: 120_000,
      stdio: [stdin, 'pipe', 'pipe'] as const,
    });
  const scratch: Scratch = {
    schema,
    dir: '',
    db: new PrismaClient({ datasourceUrl }),
    runImport: () => {
      const result = runNode(
        ['-r', require.resolve('ts-node/register'), 'prisma/seed-items.ts'],
        'ignore',
      );
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    },
  };

  try {
    const migrate = (schemaPath: string) => {
      const result = runNode(
        [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', schemaPath],
        'ignore',
      );
      if (result.status !== 0) throw new Error(result.stderr || result.stdout);
    };

    scratch.dir = mkdtempSync(join(tmpdir(), 'dkp-item-import-'));
    const migrations = join(api, 'prisma', 'migrations');
    cpSync(join(api, 'prisma', 'schema.prisma'), join(scratch.dir, 'schema.prisma'));
    cpSync(migrations, join(scratch.dir, 'migrations'), {
      recursive: true,
      filter: (path) => path !== join(migrations, importMigration),
    });
    migrate(join(scratch.dir, 'schema.prisma'));
    if (legacyItems.length > 0) {
      const literal = (value: string | number | null) =>
        value === null ? 'NULL' : typeof value === 'number' ? String(value) : `'${value}'`;
      await scratch.db.$executeRawUnsafe(
        `INSERT INTO "Item" ("id", "name", "rarity", "slot", "targetRoles", "defaultStartPrice") VALUES ` +
          legacyItems
            .map(
              (item) =>
                `(${literal(item.id)}, ${literal(item.name)}, ${literal(item.rarity)}, ` +
                `${literal(item.slot)}, ` +
                `ARRAY[${item.roles.map((role) => `'${role}'`).join(', ')}]::"ItemTargetRole"[], ` +
                `${literal(item.price)})`,
            )
            .join(', '),
      );
    }
    migrate(join(api, 'prisma', 'schema.prisma'));
    return scratch;
  } catch (error) {
    await dropScratch(scratch);
    throw error;
  }
}

async function dropScratch(scratch: Scratch | undefined): Promise<void> {
  if (!scratch) return;
  try {
    await scratch.db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${scratch.schema}" CASCADE`);
  } finally {
    await scratch.db.$disconnect();
    if (scratch.dir) rmSync(scratch.dir, { recursive: true, force: true });
  }
}

const itemsOf = (db: PrismaClient): Promise<Item[]> => db.item.findMany({ orderBy: { id: 'asc' } });

suite('Импорт игрового каталога на существующей PostgreSQL', () => {
  describe('запись выгрузки с копией из t3-beta — один предмет справочника (#427)', () => {
    const wandId = 'officer-wand';
    let scratch: Scratch | undefined;
    let beforeImport: Item;
    let firstImport: Item[];
    let secondImport: Item[];
    let firstRun: ImportRun;
    let lotItemId: string;

    const db = (): PrismaClient => scratch!.db;

    beforeAll(async () => {
      scratch = await createScratch([
        {
          id: 'legacy-item',
          name: legacyName,
          rarity: 'Эпический 3',
          slot: 'Кольцо',
          roles: ['TANK'],
          price: 125,
        },
        {
          id: 'manual-item',
          name: 'Ручной предмет теста',
          rarity: null,
          slot: null,
          roles: ['ALL'],
          price: null,
        },
        // Предмет с прода: офицеры завели его до импорта под действующим названием.
        {
          id: wandId,
          name: wandName,
          rarity: 'Эпический 3',
          slot: 'Оружие',
          roles: ['HEALER'],
          price: 500,
        },
      ]);
      await db().lootDrop.create({ data: { id: 'legacy-drop', itemId: 'legacy-item' } });
      await db().auction.create({
        data: { id: 'legacy-lot', lootDropId: 'legacy-drop', status: 'CANCELLED', durationSec: 60 },
      });
      await db().lootDrop.createMany({
        data: [
          { id: 'wand-drop-1', itemId: wandId },
          { id: 'wand-drop-2', itemId: wandId },
        ],
      });
      await db().auction.create({
        data: { id: 'wand-lot', lootDropId: 'wand-drop-1', status: 'CLOSED', durationSec: 60 },
      });
      beforeImport = await db().item.findUniqueOrThrow({ where: { id: 'legacy-item' } });
      firstRun = scratch.runImport();
      firstImport = await itemsOf(db());
      const lot = await db().auction.findUniqueOrThrow({
        where: { id: 'legacy-lot' },
        include: { lootDrop: true },
      });
      lotItemId = lot.lootDrop.itemId;
      secondImport = (scratch.runImport(), await itemsOf(db()));
    }, 300_000);

    afterAll(async () => {
      await dropScratch(scratch);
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
        isArchboss: false,
        tier: 'T1',
        iconPath: '/tl-icons/Equip/Weapon/IT_P_Sword_10002.webp',
        tlStats: { baseStats: { attack_power_main_hand: 70 } },
      });
      expect(firstImport.find((item) => item.name === 'Меч четырёх звёзд Каланты')).toBeUndefined();
    });

    it('предмет офицера обогащён действующей версией, записи под названием из t3-beta не заводится', async () => {
      // Запись офицера обновлена по своему id: название, редкость, цена и «кому нужна» — её.
      expect(await db().item.findUniqueOrThrow({ where: { id: wandId } })).toMatchObject({
        id: wandId,
        name: wandName,
        rarity: 'Эпический 3',
        targetRoles: ['HEALER'],
        defaultStartPrice: 500,
        ...wandGameFields,
      });
      expect(firstImport.filter((item) => /скипетр камнелома/i.test(item.name))).toEqual([]);
      // Оба старых дропа остались на предмете офицера.
      expect(await db().lootDrop.count({ where: { itemId: wandId } })).toBe(2);
      expect(await db().auction.count({ where: { lootDrop: { itemId: wandId } } })).toBe(1);
    });

    it('под любым названием записи с копией из t3-beta стоит ровно один предмет', () => {
      const all = JSON.parse(
        readFileSync(resolve(api, 'prisma', 'data', 'tl-items.json'), 'utf8'),
      ) as TlSeedItem[];
      const paired = groupTlSeedItems(all).filter((group) => group.names.length > 1);
      // Фасет выгрузки: проверка не должна стать пустой. 150 пар минус две, где
      // названия совпадают до регистра, — у тех одно название.
      expect(paired.length).toBe(148);
      expect(
        firstImport.filter((item) => normalizeTlName(item.name) === 'сфера черной наковальни'),
      ).toHaveLength(1);
      expect(paired.find((group) => group.primary.gameId === wandSourceId)?.names).toEqual([
        'лучезарный жезл камнелома',
        'сияющий скипетр камнелома-9',
      ]);

      const byName = new Map(firstImport.map((item) => [normalizeTlName(item.name), item]));
      const broken = paired.flatMap(({ primary, names }) => {
        const hits = names.map((name) => byName.get(name)).filter((item) => item !== undefined);
        const [only] = hits;
        return hits.length === 1 && only.name === primary.name && only.iconPath === primary.iconPath
          ? []
          : [`${primary.gameId}: ${hits.map((item) => item.name).join(' | ') || 'нет предмета'}`];
      });
      expect(broken).toEqual([]);
    });

    it('копия из t3-beta без основной записи и другое оружие того же босса импортируются отдельно', () => {
      expect(firstImport.find((item) => item.name === 'Коварный гримуар Бездны')).toMatchObject({
        tier: 'T3',
        iconPath: '/tl-icons/T3/december/wand_aa_t3_normal_003.png',
        tlStats: { specialPerk: { name: 'Благословенная дымка' } },
      });
      expect(firstImport.find((item) => item.name === 'Мерцающая жила Камнелома')).toMatchObject({
        tier: 'T1',
        iconPath: '/tl-icons/Equip/Weapon/IT_P_Wand_00012.webp',
      });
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
      const item = await db().item.findFirstOrThrow({ where: { rarity: 'Необычный' } });
      const service = new AuctionsService(db() as unknown as AuctionsDb);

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

    it('повторный импорт оставляет все 953 записи источника и ручной предмет без изменений', () => {
      expect(firstRun.status).toBe(0);
      expect(firstRun.stderr).toBe('');
      // 953 игровых предмета (1103 строки выгрузки минус 150 сведённых копий) и ручной.
      expect(firstImport).toHaveLength(954);
      expect(secondImport).toEqual(firstImport);
    });
  });

  describe('предмет офицера заведён под названием копии из t3-beta', () => {
    const wandId = 'officer-beta-wand';
    let scratch: Scratch | undefined;
    let firstImport: Item[];
    let secondImport: Item[];

    beforeAll(async () => {
      scratch = await createScratch([
        {
          id: wandId,
          name: wandBetaName,
          rarity: 'Эпический 2',
          slot: null,
          roles: ['DPS'],
          price: 300,
        },
      ]);
      await scratch.db.lootDrop.create({ data: { id: 'wand-drop', itemId: wandId } });
      await scratch.db.auction.create({
        data: { id: 'wand-lot', lootDropId: 'wand-drop', status: 'CLOSED', durationSec: 60 },
      });
      scratch.runImport();
      firstImport = await itemsOf(scratch.db);
      scratch.runImport();
      secondImport = await itemsOf(scratch.db);
    }, 300_000);

    afterAll(async () => {
      await dropScratch(scratch);
    });

    it('запись офицера обновлена по своему id, название и офицерские поля сохранены', async () => {
      const { db } = scratch!;
      expect(await db.item.findUniqueOrThrow({ where: { id: wandId } })).toMatchObject({
        id: wandId,
        name: wandBetaName,
        rarity: 'Эпический 2',
        targetRoles: ['DPS'],
        defaultStartPrice: 300,
        ...wandGameFields,
      });
      expect(await db.lootDrop.count({ where: { id: 'wand-drop', itemId: wandId } })).toBe(1);
    });

    it('под действующим названием новый предмет не заводится', () => {
      expect(firstImport.find((item) => item.name === wandName)).toBeUndefined();
      expect(firstImport).toHaveLength(953);
    });

    it('повторный импорт ничего не меняет', () => {
      expect(secondImport).toEqual(firstImport);
    });
  });

  describe('в справочнике уже оба названия одной записи — результат прежнего импорта', () => {
    const wandId = 'officer-wand';
    const duplicateId = 'import-wand';
    let scratch: Scratch | undefined;
    let run: ImportRun;

    beforeAll(async () => {
      scratch = await createScratch([
        {
          id: wandId,
          name: wandName,
          rarity: 'Эпический 3',
          slot: 'Оружие',
          roles: ['HEALER'],
          price: 500,
        },
        {
          id: duplicateId,
          name: wandBetaName,
          rarity: 'Эпический 3',
          slot: 'Оружие',
          roles: ['ALL'],
          price: null,
        },
      ]);
      await scratch.db.lootDrop.create({ data: { id: 'wand-drop', itemId: wandId } });
      await scratch.db.auction.create({
        data: { id: 'wand-lot', lootDropId: 'wand-drop', status: 'CLOSED', durationSec: 60 },
      });
      run = scratch.runImport();
    }, 300_000);

    afterAll(async () => {
      await dropScratch(scratch);
    });

    it('импорт завершается с кодом 1 и перечисляет дубль', () => {
      expect(run.status).toBe(1);
      expect(run.stdout).toContain('пропущено записей с дублями=1');
      expect(run.stderr).toContain('ДУБЛИ В СПРАВОЧНИКЕ (1)');
      expect(run.stderr).toContain(wandName);
      expect(run.stderr).toContain(wandBetaName);
      expect(run.stderr).toContain(duplicateId);
    });

    it('дубль не удалён и не изменён, остальные предметы импортированы', async () => {
      const { db } = scratch!;
      // Выбор оставляемого предмета — за офицерами: сид не трогает ни одну из записей.
      expect(await db.item.findUniqueOrThrow({ where: { id: wandId } })).toMatchObject({
        name: wandName,
        tier: null,
        iconPath: null,
        tlStats: null,
        defaultStartPrice: 500,
      });
      expect(await db.item.findUniqueOrThrow({ where: { id: duplicateId } })).toMatchObject({
        name: wandBetaName,
        tier: null,
        tlStats: null,
      });
      // 953 записи источника, одна из них в двух экземплярах.
      expect(await db.item.count()).toBe(954);
      expect(await db.item.count({ where: { name: 'Мерцающая жила Камнелома', tier: 'T1' } })).toBe(
        1,
      );
    });

    it('после объединения записей повторный импорт обогащает оставшийся предмет', async () => {
      const { db } = scratch!;
      // Уборка дубля — как на стенде после проверки, что за ним ничего не закреплено.
      await db.item.deleteMany({ where: { id: duplicateId } });
      const rerun = scratch!.runImport();

      expect(rerun.status).toBe(0);
      expect(rerun.stderr).toBe('');
      expect(rerun.stdout).toContain('создано=0');
      expect(await db.item.findUniqueOrThrow({ where: { id: wandId } })).toMatchObject({
        name: wandName,
        targetRoles: ['HEALER'],
        defaultStartPrice: 500,
        ...wandGameFields,
      });
      expect(await db.lootDrop.count({ where: { itemId: wandId } })).toBe(1);
      expect(await db.item.count()).toBe(953);
    });
  });
});
