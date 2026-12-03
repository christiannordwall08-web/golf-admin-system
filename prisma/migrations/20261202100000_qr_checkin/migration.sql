-- QR-incheckning för bollplockare (ersätter GPS-beviset). Additiv ändring: nya kolumner är valfria eller har standardvärde.
-- GPS-kolumnerna och tabellerna ligger kvar (utgående, inga nya positioner skrivs) så att äldre pass fortfarande kan visas.

ALTER TYPE "NotificationType" ADD VALUE 'PRESENCE_MISSING';

ALTER TABLE "BollplockareSettings" ADD COLUMN "qrToken" TEXT;
ALTER TABLE "BollplockareSettings" ADD COLUMN "qrTokenChangedAt" TIMESTAMPTZ(3);
ALTER TABLE "BollplockareSettings" ADD COLUMN "qrMode" TEXT NOT NULL DEFAULT 'FIXED';
ALTER TABLE "BollplockareSettings" ADD COLUMN "photoRequired" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "BollplockareSettings" ADD COLUMN "photoRetentionDays" INTEGER NOT NULL DEFAULT 90;
ALTER TABLE "BollplockareSettings" ADD COLUMN "signName" TEXT NOT NULL DEFAULT 'Rangen';
ALTER TABLE "BollplockareSettings" ADD CONSTRAINT "BollplockareSettings_qr_check" CHECK ("qrMode" IN ('FIXED', 'ROTATING') AND "photoRetentionDays" BETWEEN 7 AND 730);

ALTER TABLE "BollplockareSession" ADD COLUMN "checkInMethod" TEXT;
ALTER TABLE "BollplockareSession" ADD COLUMN "checkOutMethod" TEXT;
ALTER TABLE "BollplockareSession" ADD COLUMN "attestedName" TEXT;
ALTER TABLE "BollplockareSession" ADD COLUMN "photoKey" TEXT;
ALTER TABLE "BollplockareSession" ADD COLUMN "photoMime" TEXT;
ALTER TABLE "BollplockareSession" ADD COLUMN "photoSize" INTEGER;
ALTER TABLE "BollplockareSession" ADD COLUMN "photoSha256" TEXT;
ALTER TABLE "BollplockareSession" ADD COLUMN "photoDeletedAt" TIMESTAMPTZ(3);
ALTER TABLE "BollplockareSession" ADD COLUMN "witnessStatus" TEXT;
ALTER TABLE "BollplockareSession" ADD COLUMN "witnessById" TEXT;
ALTER TABLE "BollplockareSession" ADD COLUMN "witnessAt" TIMESTAMPTZ(3);
ALTER TABLE "BollplockareSession" ADD COLUMN "witnessNote" TEXT;
ALTER TABLE "BollplockareSession" ADD CONSTRAINT "BollplockareSession_method_check" CHECK (
  ("checkInMethod" IS NULL OR "checkInMethod" IN ('QR', 'MANUAL', 'GPS'))
  AND ("checkOutMethod" IS NULL OR "checkOutMethod" IN ('QR', 'MANUAL', 'GPS', 'AUTO'))
  AND ("witnessStatus" IS NULL OR "witnessStatus" IN ('OK', 'MISSING'))
);
ALTER TABLE "BollplockareSession" ADD CONSTRAINT "BollplockareSession_witnessById_fkey" FOREIGN KEY ("witnessById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
