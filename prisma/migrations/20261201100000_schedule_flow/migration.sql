-- Schemaflöde på månadsnivå: Admin kan fastställa ett schema ("Slutgiltigt"), samt notistyper för påminnelser.
-- Additiv ändring: inget befintligt ändras.

ALTER TYPE "NotificationType" ADD VALUE 'SCHEDULE_PUBLISH_DUE';
ALTER TYPE "NotificationType" ADD VALUE 'SCHEDULE_REMINDER';
ALTER TYPE "NotificationType" ADD VALUE 'SCHEDULE_FINALIZED';

ALTER TABLE "Schedule" ADD COLUMN "finalizedAt" TIMESTAMPTZ(3);
ALTER TABLE "Schedule" ADD COLUMN "finalizedById" TEXT;
ALTER TABLE "Schedule" ADD COLUMN "finalizedFingerprint" TEXT;
ALTER TABLE "Schedule" ADD CONSTRAINT "Schedule_finalizedById_fkey" FOREIGN KEY ("finalizedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
