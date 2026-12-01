-- Tvåfaktorsinloggning (TOTP) för administratörer. Additiv ändring: befintliga konton får ingen tvåfaktor (NULL).
-- Hemligheten lagras krypterad (AES-256-GCM, nyckel härledd ur APP_SECRET), återställningskoder som SHA-256-hashar.
ALTER TABLE "User" ADD COLUMN "totpSecretEnc" TEXT;
ALTER TABLE "User" ADD COLUMN "totpPendingEnc" TEXT;
ALTER TABLE "User" ADD COLUMN "totpEnabledAt" TIMESTAMPTZ(3);
ALTER TABLE "User" ADD COLUMN "totpLastStep" INTEGER;
ALTER TABLE "User" ADD COLUMN "totpRecoveryHashes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
-- Aktiverad tvåfaktor kräver en sparad hemlighet.
ALTER TABLE "User" ADD CONSTRAINT "User_totp_consistent_chk" CHECK ("totpEnabledAt" IS NULL OR "totpSecretEnc" IS NOT NULL);
