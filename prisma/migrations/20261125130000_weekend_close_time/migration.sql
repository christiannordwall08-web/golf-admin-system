-- Stängningstid lördag, söndag och allmän helgdag (valfri). Additiv ändring: befintliga rader får NULL = samma tid alla dagar.
ALTER TABLE "BollplockareSettings" ADD COLUMN "weekendCloseTime" TEXT;

ALTER TABLE "BollplockareSettings"
  ADD CONSTRAINT "BollplockareSettings_weekend_close_time_chk"
  CHECK ("weekendCloseTime" IS NULL OR "weekendCloseTime" ~ '^(0[6-9]|1[0-9]|2[0-3]):[0-5][0-9]$');
