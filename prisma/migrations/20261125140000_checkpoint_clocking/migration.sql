-- Bollplockare: position kontrolleras bara vid incheckning och utcheckning (ingen löpande spårning).
-- Längsta pass i minuter: ett pass utan utcheckning stängs automatiskt efter så här lång tid och märks för granskning.
-- Additiv ändring: inga kolumner tas bort (verificationSeconds, staleAfterSeconds och returnHysteresisMeters finns kvar men används inte längre).
ALTER TABLE "BollplockareSettings" ADD COLUMN "maxShiftMinutes" INTEGER NOT NULL DEFAULT 180;
ALTER TABLE "BollplockareSettings" ADD CONSTRAINT "BollplockareSettings_max_shift_chk" CHECK ("maxShiftMinutes" BETWEEN 60 AND 1440);

-- Påminnelse "Du är fortfarande incheckad": tidigare 240 min, nu 120 min som standard (befintliga rader med det gamla standardvärdet följer med).
ALTER TABLE "BollplockareSettings" ALTER COLUMN "clockOutReminderMinutes" SET DEFAULT 120;
UPDATE "BollplockareSettings" SET "clockOutReminderMinutes" = 120 WHERE "clockOutReminderMinutes" = 240;
