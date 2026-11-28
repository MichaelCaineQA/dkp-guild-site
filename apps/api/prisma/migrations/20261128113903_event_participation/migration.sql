-- CreateEnum
CREATE TYPE "EventParticipation" AS ENUM ('MANDATORY', 'VOLUNTARY');

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "participation" "EventParticipation" NOT NULL DEFAULT 'MANDATORY';
