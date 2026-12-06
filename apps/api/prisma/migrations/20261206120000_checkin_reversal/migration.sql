ALTER TYPE "CheckInStatus" ADD VALUE 'REVOKED';

ALTER TABLE "DkpEntry" ADD COLUMN "checkinPhase" "CheckInPhase";
