# Hostingförslag (december 2026)

Krav: data i EU, HTTPS, egen domän, PostgreSQL 17 med backup, en disk för krypterade bilder (`STORAGE_DIR`), en cron som anropar `/api/internal/sweeps` var 5:e minut och övervakning av `/api/health`. Användningen är liten (tiotals personer), så den minsta storleken räcker i början.

| Alternativ | Ungefärligt pris per månad | Skötsel | Passar när |
|---|---|---|---|
| **A. Render, Frankfurt (rekommenderas)** | Webbtjänst Starter 7 USD + Postgres Basic från 6 USD + lagring (disk och databas, några USD) ≈ **15–20 USD** | Minst: HTTPS, deploy från GitHub och databas sköts av Render | Ni vill inte sköta en server själva |
| B. Hetzner VPS (Tyskland/Finland) med `docker-compose.yml` + Caddy | Minsta server ≈ 5–6 EUR + Hetzners backup (+20 %) + Storage Box för databasdumpar ≈ **10 EUR** | Ni sköter uppdateringar, backup och övervakning själva | Billigast, och någon av er är bekväm med Linux |
| C. Railway | Hobby 5 USD (räknas av mot användning) + resurser ≈ **10–20 USD** | Liten | Alternativ till A |

Priserna ändras ofta (Hetzner höjde två gånger under 2026). Kontrollera dem på leverantörens sida innan ni beställer. Moms tillkommer.

## Varför A
- Ni är två som bygger på fritiden: ingen server att patcha och en databas med inbyggd backup.
- Frankfurt-regionen håller personaldata inom EU.
- Om Starter-instansen (512 MB) blir för liten byter ni storlek i Renders panel utan att flytta något.

## Så sätts A upp (cirka en timme, kräver ett Render-konto och domänen)
1. Skapa Postgres (Frankfurt). Kopiera den interna adressen till `DATABASE_URL`.
2. Skapa en webbtjänst från GitHub-repot (gren `main`). Byggkommando `npm ci && npm run build`, startkommando `npx prisma migrate deploy && npm start`.
3. Lägg till en disk (1 GB räcker länge) monterad på t.ex. `/data` och sätt `STORAGE_DIR=/data`.
4. Miljövariabler (se `.env.example` och DRIFT.md): `DATABASE_URL`, `APP_SECRET` (skapa med `openssl rand -base64 48`, **spara den säkert, byt den aldrig**), `SWEEP_SECRET`, `TRUST_PROXY=true`, och för push `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` och `WEB_PUSH_SUBJECT`.
5. Egen domän: lägg till domänen i Render och en CNAME-post hos domänleverantören. HTTPS-certifikatet ordnas automatiskt.
6. Cron: ett Render Cron Job (eller en gratis cron-tjänst) som var 5:e minut kör `curl -X POST -H "Authorization: Bearer $SWEEP_SECRET" https://<domän>/api/internal/sweeps`.
7. Övervakning: en gratis upptidstjänst som anropar `https://<domän>/api/health` och mejlar er vid fel.
8. Backup: kontrollera vilken backup databasplanen har. Gör dessutom en egen månatlig `pg_dump` som sparas utanför Render, och prova att läsa tillbaka den en gång innan riktig personal släpps in. Säkerhetskopiera även disken med bilderna.
9. Skapa första administratören, slå på tvåfaktor och gå igenom checklistan i SAKERHETSGRANSKNING.md.
