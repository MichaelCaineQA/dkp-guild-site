-- Импорт игрового каталога Throne and Liberty (prisma/seed-items.ts): три
-- необязательных поля у предмета справочника. Существующие записи не
-- трогаются: поля заполняет только сид импорта.
ALTER TABLE "Item"
  ADD COLUMN "iconPath" TEXT,
  ADD COLUMN "tier" TEXT,
  ADD COLUMN "tlStats" JSONB;
