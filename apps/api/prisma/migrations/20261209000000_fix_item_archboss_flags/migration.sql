-- #432: классификация по текущим названию, слоту и редкости справочника.
-- Список имён соответствует isTlArchboss в packages/shared/src/tl-items.ts.
WITH classified AS (
  SELECT "id", (
    COALESCE("slot" IN ('Оружие', 'WEAPON'), false)
    AND "rarity" IS DISTINCT FROM 'Легендарный'
    AND translate(lower("name"), '’‘ʼ', repeat(chr(39), 3))
      ~ '(бел''адир|тевент|браук|корди|делуз нуа|делуз ноа)'
  ) AS "isArchboss"
  FROM "Item"
)
UPDATE "Item" AS item
SET "isArchboss" = classified."isArchboss"
FROM classified
WHERE item."id" = classified."id"
  AND item."isArchboss" IS DISTINCT FROM classified."isArchboss";
