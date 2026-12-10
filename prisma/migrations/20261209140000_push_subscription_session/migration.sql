-- Pushprenumerationer hör till inloggningen (sessionen) på enheten och raderas med den: vid utloggning, inaktivering,
-- ny kod, lösenordsbyte och när sessionen går ut. Befintliga prenumerationer saknar session och tas bort. De kopplas in
-- igen nästa gång personen öppnar Mitt konto/Profil på enheten (webbläsaren har kvar sin prenumeration).
DELETE FROM "PushSubscription";

ALTER TABLE "PushSubscription" ADD COLUMN "sessionId" TEXT NOT NULL;

CREATE INDEX "PushSubscription_sessionId_idx" ON "PushSubscription"("sessionId");

ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
