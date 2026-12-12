# Säkerhetsgenomgång före start med riktig personal (december 2026)

## Kontrollerat i koden
- **Inloggning:** varje route och serveråtgärd kräver inloggning. Undantagen är avsiktliga: `/api/health` (visar inga detaljer), sweep-routen (hemlighet krävs) och förhandsvisningen (`/dev`, spärrad utanför lokal utveckling). Behörigheten kontrolleras på servern (`requireAdminArea`/`requireEmployeeArea`, `requirePermission`, `can`).
- **Sessioner:** cookien är `httpOnly`, `secure` i drift och `sameSite=lax`. Den löper ut efter en veckas inaktivitet. Lösenordsbyte avslutar andra inloggningar.
- **Lösenord och tvåfaktor:** argon2 för lösenord, spärr efter upprepade felförsök, tvåfaktor för Admin med krypterade hemligheter.
- **Webbläsarskydd:** CSP och HSTS i drift, inga ramar, `nosniff`. Server Actions skyddas mot CSRF av Next.js ursprungskontroll.
- **Filer:** dagsavslut och profilbilder sparas krypterade (AES-256-GCM). Bildtypen avgörs av innehållet och inte av filnamnet. Bilder visas bara för behöriga, med `nosniff` och en egen CSP.
- **Push:** servern skickar bara till kända push-tjänster (skydd mot att den luras att anropa interna adresser).
- **Chatt:** React escapar all text, så inga skript kan köras via meddelanden. Personal ser bara sina grupper och sina egna direktchattar. Admin kan inte läsa andras direktchattar. Högst 20 meddelanden per minut och person.
- **Loggar:** revisionsloggen går inte att ändra (trigger i databasen) och innehåller inga lösenord, telefonnummer eller meddelandetexter.

## Kända punkter
- `npm audit` visar en kritisk sårbarhet i `cross-spawn` (via Prismas utvecklingsverktyg). Den gäller bara när batchfiler körs på Windows och påverkar inte appen i drift på Linux. Uppdatera när Prisma släpper en fix.
- Databastesterna för de nya funktionerna har inte kunnat köras i Claudes miljö. CI kör dem vid PR. **Mergea inget som inte är grönt.**

## Checklista innan riktig personal släpps in
1. `APP_SECRET`, `SWEEP_SECRET` och (för push) VAPID-nycklarna är satta i drift och sparade på ett säkert ställe utanför servern.
2. Tvåfaktor är påslaget för alla administratörer.
3. Backup av databasen **och** bilddisken är testad: läs tillbaka den en gång.
4. `main` är skyddad på GitHub (bara PR med grönt CI). Gamla grenar är städade.
5. Ingen testdata i drift (`isTestData`) och `DEV_PREVIEW` är inte satt.
6. Personalen informeras om vad som sparas: schema, tid, dagsavslut, chatt och, för bollplockare, tid, ett foto på rangen och ett självskrivet namn vid in- och utcheckning med QR-kod (ingen plats sparas). Skriv en kort integritetstext, eftersom personal under 18 år kan finnas med.
7. Övervakningen av `/api/health` larmar till minst två personer.
