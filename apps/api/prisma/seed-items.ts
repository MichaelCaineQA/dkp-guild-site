import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient, Prisma } from '@prisma/client';
import { dedupeTlItems, tlItemStatsFromSeed, type TlSeedItem } from '@dkp/shared';

/**
 * Импорт игрового каталога Throne and Liberty в справочник предметов
 * (дата-майн клиента игры через tl-build.ru, v=t3-beta от 2026-12-05;
 * решение владельца от 2026-12-06 — см. docs/agent-memory/decisions.md).
 *
 * Источник данных: prisma/data/tl-items.json (подготовка выгрузки —
 * scripts/build_tl_items_data.py вне репозитория).
 *
 * Идемпотентен, как seed-dev: upsert по уникальному имени предмета.
 * Существующим предметам обновляет только игровые поля (rarity, slot,
 * tier, iconPath, isArchboss, tlStats); рекомендованная цена и «кому
 * нужна» офицеров не трогаются. У новых предметов targetRoles=['ALL'],
 * defaultStartPrice=null — цену задаёт офицер при выставлении лота.
 *
 * В docker-подъём и e2e не входит — запускается вручную: pnpm db:seed:items.
 */

const prisma = new PrismaClient();
const TX_TIMEOUT = 900_000;
const TX_MAXWAIT = 60_000;

function loadSeedItems(): TlSeedItem[] {
  const path = resolve(__dirname, 'data', 'tl-items.json');
  const raw = JSON.parse(readFileSync(path, 'utf8')) as TlSeedItem[];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`tl-items.json пуст или повреждён: ${path}`);
  }
  return raw;
}

async function main(): Promise<void> {
  const all = loadSeedItems();
  const items = dedupeTlItems(all);
  const skippedDuplicates = all.length - items.length;

  // Структуру tlStats проверяем до транзакции: битая строка в выгрузке
  // не должна откатывать весь импорт на середине.
  const stats = new Map(items.map((item) => [item.name, tlItemStatsFromSeed(item)]));

  const before = await prisma.item.count();

  await prisma.$transaction(
    async (tx) => {
      for (const item of items) {
        // Json-колонка Prisma не принимает JS-null: tlStats есть у всех
        // строк выгрузки, поэтому всегда пишем объект; JSON.stringify
        // выравнивает тип под InputJsonValue (внутри допустимы json-null).
        const rawStats = stats.get(item.name);
        const tlStats = JSON.parse(JSON.stringify(rawStats)) as Prisma.InputJsonValue;
        const gameFields = {
          rarity: item.rarity,
          slot: item.slot,
          tier: item.tier,
          iconPath: item.iconPath,
          isArchboss: item.isArchboss,
          tlStats,
        };
        await tx.item.upsert({
          where: { name: item.name },
          update: gameFields,
          create: {
            name: item.name,
            ...gameFields,
            targetRoles: ['ALL'],
            defaultStartPrice: null,
          },
        });
      }
    },
    { timeout: TX_TIMEOUT, maxWait: TX_MAXWAIT },
  );

  const after = await prisma.item.count();
  console.log(
    `seed-items: готово. Выгрузка=${all.length}, после дедупа=${items.length}, ` +
      `повторов пропущено=${skippedDuplicates}, создано=${after - before}, всего в справочнике=${after}`,
  );
}

main()
  .catch((err) => {
    console.error('seed-items упал:', err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
