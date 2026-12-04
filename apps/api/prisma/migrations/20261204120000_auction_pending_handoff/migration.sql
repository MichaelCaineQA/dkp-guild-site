-- «Ожидает выдачи» и подтверждение фактической передачи предмета
-- (#388, решение 28). Миграция только добавляет: уже закрытые лоты остаются
-- CLOSED, а автор и время исторических выдач не выдумываются — у прежних
-- записей выдачи отметка о передаче пуста.
ALTER TYPE "AuctionStatus" ADD VALUE 'PENDING_HANDOFF';

-- AlterTable
ALTER TABLE "LootAward" ADD COLUMN "handedOffAt" TIMESTAMP(3);
ALTER TABLE "LootAward" ADD COLUMN "handedOffById" TEXT;
ALTER TABLE "LootAward" ADD COLUMN "handedOffByAdmin" BOOLEAN NOT NULL DEFAULT false;

-- AddForeignKey
ALTER TABLE "LootAward" ADD CONSTRAINT "LootAward_handedOffById_fkey" FOREIGN KEY ("handedOffById") REFERENCES "Member"("id") ON DELETE SET NULL ON UPDATE CASCADE;
