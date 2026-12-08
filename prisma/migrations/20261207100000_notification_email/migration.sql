-- Mejlutskick av notiser (t.ex. nytt schema): markerar när ett mejl skickats. Bara en ny kolumn, inget raderas.
ALTER TABLE "Notification" ADD COLUMN "emailedAt" TIMESTAMPTZ(3);
