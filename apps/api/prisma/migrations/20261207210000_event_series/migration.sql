-- CreateTable
CREATE TABLE "EventSeries" (
    "id" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "until" TIMESTAMP(3),
    "initialThrough" TIMESTAMP(3) NOT NULL,
    "repeat" TEXT NOT NULL,
    "interval" INTEGER NOT NULL,
    "offsetMinutes" INTEGER NOT NULL,
    "weekdays" INTEGER[],
    "monthPattern" TEXT NOT NULL,
    "skippedIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "timeShiftMinutes" INTEGER NOT NULL DEFAULT 0,
    "durationMinutes" INTEGER,
    "name" TEXT NOT NULL,
    "eventTypeId" TEXT NOT NULL,
    "mode" "EventMode" NOT NULL,
    "scope" "EventScope" NOT NULL,
    "kpId" TEXT,
    "packId" TEXT,
    "raidLeadId" TEXT NOT NULL,
    "creatorId" TEXT,
    "dkpReward" INTEGER NOT NULL,
    "raidLeadBonusPercent" INTEGER NOT NULL,
    "place" TEXT,
    "notes" TEXT,

    CONSTRAINT "EventSeries_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "EventSeries" ADD CONSTRAINT "EventSeries_eventTypeId_fkey" FOREIGN KEY ("eventTypeId") REFERENCES "EventType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSeries" ADD CONSTRAINT "EventSeries_kpId_fkey" FOREIGN KEY ("kpId") REFERENCES "KP"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSeries" ADD CONSTRAINT "EventSeries_packId_fkey" FOREIGN KEY ("packId") REFERENCES "Pack"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSeries" ADD CONSTRAINT "EventSeries_raidLeadId_fkey" FOREIGN KEY ("raidLeadId") REFERENCES "Member"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSeries" ADD CONSTRAINT "EventSeries_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Member"("id") ON DELETE SET NULL ON UPDATE CASCADE;
