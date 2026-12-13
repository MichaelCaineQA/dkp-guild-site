-- CreateEnum
CREATE TYPE "TelegramNotificationKind" AS ENUM ('CONFIRM', 'TEST', 'OUTBID', 'WON');

-- CreateEnum
CREATE TYPE "TelegramNotificationStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'CANCELLED');

-- AlterTable
ALTER TABLE "LootAward" ADD COLUMN     "winnerRevision" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "TelegramLink" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "outbid" BOOLEAN NOT NULL DEFAULT false,
    "won" BOOLEAN NOT NULL DEFAULT false,
    "blockedAt" TIMESTAMP(3),

    CONSTRAINT "TelegramLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramChallenge" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "chatId" TEXT,
    "userId" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TelegramChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramNotification" (
    "id" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "kind" "TelegramNotificationKind" NOT NULL,
    "auctionId" TEXT,
    "bidId" TEXT,
    "winnerRevision" INTEGER,
    "status" "TelegramNotificationStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelegramNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramDeliveryGate" (
    "botId" TEXT NOT NULL,
    "resumeAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelegramDeliveryGate_pkey" PRIMARY KEY ("botId")
);

-- CreateIndex
CREATE UNIQUE INDEX "TelegramLink_memberId_key" ON "TelegramLink"("memberId");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramLink_botId_userId_key" ON "TelegramLink"("botId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramLink_botId_chatId_key" ON "TelegramLink"("botId", "chatId");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramChallenge_memberId_key" ON "TelegramChallenge"("memberId");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramChallenge_tokenHash_key" ON "TelegramChallenge"("tokenHash");

-- CreateIndex
CREATE INDEX "TelegramNotification_botId_status_availableAt_idx" ON "TelegramNotification"("botId", "status", "availableAt");

-- CreateIndex
CREATE INDEX "TelegramNotification_targetId_kind_createdAt_idx" ON "TelegramNotification"("targetId", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "TelegramNotification_auctionId_kind_status_idx" ON "TelegramNotification"("auctionId", "kind", "status");

-- AddForeignKey
ALTER TABLE "TelegramLink" ADD CONSTRAINT "TelegramLink_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelegramChallenge" ADD CONSTRAINT "TelegramChallenge_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelegramNotification" ADD CONSTRAINT "TelegramNotification_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE;
