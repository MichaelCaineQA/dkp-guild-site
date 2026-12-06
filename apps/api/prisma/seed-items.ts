import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient, Prisma } from '@prisma/client';
import { dedupeTlItems, matchTlSeedItems, tlItemStatsFromSeed, type TlSeedItem } from '@dkp/shared';

/**
 * Импорт игрового каталога Throne and Liberty в справочник предметов
 * (дата-майн клиента игры через tl-build.ru, v=t3-beta от 2026-12-05;
 * решение владельца от 2026-12-06 — см. PLAN.md, раздел 12).
 *
 * Источник данных: prisma/data/tl-items.json (подготовка выгрузки —
 * scripts/build_tl_items_data.py вне репозитория).
 *
 * Безопасен для прода, где предметы заведены офицерами и на них завязаны
 * лоты аукциона: совпадение по нормализованному названию (регистр и «ё»
 * не важны) обновляет существующую запись по её id — id и написание
 * названия сохраняются. Рекомендованная цена, «кому нужна» и редкость
 * офицеров не перезаписываются (прокачанное качество «Эпический 3»
 * важнее игрового базового); слот актуализируется по игре. Новым
 * предметам — targetRoles=['ALL'], defaultStartPrice=null.
 *
 * Идемпотентен: повторный запуск не создаёт и не меняет лишнего.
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

  const existing = await prisma.item.findMany({
    select: { id: true, name: true, rarity: true, slot: true },
  });
  const { matched, unmatched } = matchTlSeedItems(items, existing);
  const existingById = new Map(existing.map((row) => [row.id, row]));

  const before = await prisma.item.count();

  await prisma.$transaction(
    async (tx) => {
      // Json-колонка Prisma не принимает JS-null: tlStats есть у всех строк
      // выгрузки, поэтому всегда пишем объект; JSON.stringify выравнивает
      // тип под InputJsonValue (внутри допустимы json-null).
      const tlStatsOf = (name: string) =>
        JSON.parse(JSON.stringify(stats.get(name))) as Prisma.InputJsonValue;

      for (const { seed, existingId } of matched) {
        const current = existingById.get(existingId)!;
        await tx.item.update({
          where: { id: existingId },
          data: {
            // Редкость офицера не перезаписывается (прокачанное качество),
            // пустая — заполняется из игры.
            rarity: current.rarity ?? seed.rarity,
            slot: seed.slot,
            tier: seed.tier,
            iconPath: seed.iconPath,
            isArchboss: seed.isArchboss,
            tlStats: tlStatsOf(seed.name),
          },
        });
      }

      for (const seed of unmatched) {
        await tx.item.upsert({
          where: { name: seed.name },
          create: {
            name: seed.name,
            rarity: seed.rarity,
            slot: seed.slot,
            tier: seed.tier,
            iconPath: seed.iconPath,
            isArchboss: seed.isArchboss,
            tlStats: tlStatsOf(seed.name),
            targetRoles: ['ALL'],
            defaultStartPrice: null,
          },
          // Здесь быть не должно (строка не совпала ни с одной записью),
          // но при гонках обновляем только игровые поля.
          update: {
            tier: seed.tier,
            iconPath: seed.iconPath,
            isArchboss: seed.isArchboss,
            tlStats: tlStatsOf(seed.name),
          },
        });
      }
    },
    { timeout: TX_TIMEOUT, maxWait: TX_MAXWAIT },
  );

  const after = await prisma.item.count();
  console.log(
    `seed-items: готово. Выгрузка=${all.length}, после дедупа=${items.length}, ` +
      `повторов пропущено=${skippedDuplicates}, совпало с существующими=${matched.length} (обновлены по id), ` +
      `создано=${after - before}, всего в справочнике=${after}`,
  );
}

main()
  .catch((err) => {
    console.error('seed-items упал:', err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
