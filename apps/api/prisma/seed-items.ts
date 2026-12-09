import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient, Prisma } from '@prisma/client';
import {
  groupTlSeedItems,
  isTlArchboss,
  matchTlSeedItems,
  tlItemStatsFromSeed,
  type TlSeedItem,
} from '@dkp/shared';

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
 * названия сохраняются. Одна запись выгрузки — один предмет: у копий из
 * t3-beta (id с суффиксом `_t3beta`) то же название не всегда, поэтому
 * сопоставление идёт по любому названию записи, а новые предметы заводятся
 * под названием действующей версии (issue #427). Рекомендованная цена,
 * «кому нужна» и редкость офицеров не перезаписываются (прокачанное качество
 * «Эпический 3» важнее игрового базового); слот актуализируется по игре.
 * Новым предметам — targetRoles=['ALL'], defaultStartPrice=null.
 *
 * Идемпотентен: повторный запуск не создаёт и не меняет лишнего. Ничего не
 * удаляет: если под названиями одной записи выгрузки в справочнике уже
 * стоят несколько предметов (так вышло у прежнего импорта), запись
 * пропускается, а запуск завершается с кодом 1 и списком дублей.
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
  const groups = groupTlSeedItems(all);
  const foldedVariants = all.length - groups.length;

  // Структуру tlStats проверяем до транзакции: битая строка в выгрузке
  // не должна откатывать весь импорт на середине.
  const stats = new Map<TlSeedItem, ReturnType<typeof tlItemStatsFromSeed>>();
  for (const { primary } of groups) stats.set(primary, tlItemStatsFromSeed(primary));

  const existing = await prisma.item.findMany({
    select: { id: true, name: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const { matched, unmatched, duplicates } = matchTlSeedItems(groups, existing);

  const before = await prisma.item.count();

  await prisma.$transaction(
    async (tx) => {
      // Json-колонка Prisma не принимает JS-null: tlStats есть у всех строк
      // выгрузки, поэтому всегда пишем объект; JSON.stringify выравнивает
      // тип под InputJsonValue (внутри допустимы json-null).
      const tlStatsOf = (seed: TlSeedItem) =>
        JSON.parse(JSON.stringify(stats.get(seed))) as Prisma.InputJsonValue;

      for (const { seed, existingId } of matched) {
        if (seed.rarity !== null) {
          // Заполняем только пустое поле, включая случай параллельной правки офицера.
          await tx.item.updateMany({
            where: { id: existingId, rarity: null },
            data: { rarity: seed.rarity },
          });
        }
        const item = await tx.item.update({
          where: { id: existingId },
          data: {
            slot: seed.slot,
            tier: seed.tier,
            iconPath: seed.iconPath,
            tlStats: tlStatsOf(seed),
          },
        });
        const isArchboss = isTlArchboss(item.slot, item.name, item.rarity);
        if (item.isArchboss !== isArchboss) {
          await tx.item.update({ where: { id: item.id }, data: { isArchboss } });
        }
      }

      for (const seed of unmatched) {
        const item = await tx.item.upsert({
          where: { name: seed.name },
          create: {
            name: seed.name,
            rarity: seed.rarity,
            slot: seed.slot,
            tier: seed.tier,
            iconPath: seed.iconPath,
            isArchboss: isTlArchboss(seed.slot, seed.name, seed.rarity),
            tlStats: tlStatsOf(seed),
            targetRoles: ['ALL'],
            defaultStartPrice: null,
          },
          // Здесь быть не должно (строка не совпала ни с одной записью),
          // но при гонках обновляем только игровые поля.
          update: {
            tier: seed.tier,
            iconPath: seed.iconPath,
            tlStats: tlStatsOf(seed),
          },
        });
        const isArchboss = isTlArchboss(item.slot, item.name, item.rarity);
        if (item.isArchboss !== isArchboss) {
          await tx.item.update({ where: { id: item.id }, data: { isArchboss } });
        }
      }
    },
    { timeout: TX_TIMEOUT, maxWait: TX_MAXWAIT },
  );

  const after = await prisma.item.count();
  console.log(
    `seed-items: готово. Выгрузка=${all.length}, записей источника=${groups.length} ` +
      `(сведено вариантов=${foldedVariants}), совпало с существующими=${matched.length} ` +
      `(обновлены по id), создано=${after - before}, всего в справочнике=${after}` +
      (duplicates.length > 0 ? `, пропущено записей с дублями=${duplicates.length}` : ''),
  );

  if (duplicates.length > 0) {
    const names = new Map(existing.map((row) => [row.id, row.name]));
    console.error(
      `seed-items: ДУБЛИ В СПРАВОЧНИКЕ (${duplicates.length}): под разными названиями ` +
        'одной записи выгрузки стоит несколько предметов. Эти записи пропущены — ничего не ' +
        'удалено и не изменено. Оставьте один предмет и повторите запуск:',
    );
    for (const { seed, existingIds } of duplicates) {
      const rows = existingIds.map((id) => `«${names.get(id) ?? id}» (${id})`).join(', ');
      console.error(`  - ${seed.gameId} «${seed.name}»: ${rows}`);
    }
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('seed-items упал:', err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
