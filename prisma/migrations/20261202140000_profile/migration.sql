-- Profil: bild (krypterad fil, se docs/PROFIL.md) och anhörigkontakt.
ALTER TABLE "User" ADD COLUMN "avatarKey" TEXT,
ADD COLUMN "avatarUpdatedAt" TIMESTAMPTZ(3);

ALTER TABLE "Employee" ADD COLUMN "emergencyContactName" TEXT,
ADD COLUMN "emergencyContactPhone" TEXT;

ALTER TABLE "User" ADD CONSTRAINT "User_avatarKey_format" CHECK ("avatarKey" IS NULL OR "avatarKey" ~ '^avatars/[A-Za-z0-9_-]+/[a-f0-9]{16}\.(jpg|png|webp)$');
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_emergencyContact_length" CHECK (length(coalesce("emergencyContactName", '')) <= 100 AND length(coalesce("emergencyContactPhone", '')) <= 40);
