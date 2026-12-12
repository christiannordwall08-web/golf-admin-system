# Drift: så får du systemet ut på riktigt

Den här guiden beskriver vad som behövs för att köra Golf Admin System för riktig personal. Allt här är **skrivet utifrån koden** och provat där det står. Det som kräver ett val av dig (hosting, budget) är markerat **Beslut**.

## 1. Vad som krävs

| Del | Krav |
|---|---|
| Server | Något som kör Node.js 22 eller Docker. Appen är en vanlig Next.js-server (`npm run build`, `npm start`). |
| Databas | PostgreSQL 15 eller nyare (provad mot 17). Hanterad databas rekommenderas (automatiska backuper). |
| **HTTPS** | **Obligatoriskt.** Webbläsaren ger bara kameran (foto vid utcheckning) till sidor över https (undantaget localhost). Utan https fungerar inte bollplockarnas utcheckning. |
| Fillagring | En mapp som överlever omstarter (`STORAGE_DIR`) för dagsavslutsbilder och bollplockarnas foton. På en hanterad plattform: en monterad disk/volym. |
| Schemalagt anrop | En cron-tjänst som anropar appen (se punkt 5). |

**Beslut: hosting och budget.** Det finns ingen vald leverantör. Två vägar som båda fungerar:
- **Egen liten server (VPS) med Docker:** använd `docker-compose.yml` i repot. Billigt och enkelt, men du sköter backup och uppdateringar själv.
- **Hanterad plattform** (en app-tjänst + en hanterad PostgreSQL): minst underhåll, högre kostnad. Kräver en persistent disk för filerna.

Välj region i EU/Sverige (personuppgifter, se docs/BOLLPLOCKARE-INCHECKNING.md avsnitt om integritet).

## 2. Miljövariabler

| Variabel | Värde |
|---|---|
| `DATABASE_URL` | `postgresql://användare:lösenord@värd:5432/golf_admin` |
| `APP_URL` | Appens publika adress, t.ex. `https://golf.example.se` |
| `SWEEP_SECRET` | Minst 24 slumpade tecken. Utan värde är den schemalagda vägen avstängd (404). |
| `APP_SECRET` | Minst 32 slumpade tecken (`openssl rand -base64 48`). Krypterar tvåfaktorshemligheter, signerar inloggningssteget och **krypterar alla uppladdade bilder (dagsavslut)**. **Krävs i drift: utan den går det inte att skicka in dagsavslut. Byt den aldrig** efter att någon slagit på tvåfaktor eller skickat in ett avslut (då går bilderna inte att läsa och alla tvåfaktorer måste nollställas). **Förvara den SKILT från backupen** (lösenordshanterare eller kassaskåp, helst på två ställen) men spara den säkert: ligger den bredvid backupen är krypteringen meningslös, och tappar du den går alla bilder och tvåfaktorer förlorade. Se avsnitt 7. |
| `TRUST_PROXY` | `true` när appen står bakom en omvänd proxy som sätter `X-Forwarded-For` (Caddy gör det). Slår på begränsning av felaktiga inloggningar per anslutning (20 per 15 minuter). Utan proxy: lämna av (då ignoreras rubrikerna helt). |
| `TRUSTED_PROXY_COUNT` | Antal proxyar framför appen, standard `1`. `X-Forwarded-For` läses från **höger** (varje proxy lägger till sin adress sist), så en adress som klienten själv skrivit längst till vänster räknas aldrig. Cloudflare framför nginx: `2`. Gäller bara med `TRUST_PROXY=true`. |
| `REQUIRE_ADMIN_2FA` | `true` kräver tvåfaktor av alla administratörer: den som saknar den når bara Mitt konto tills den är påslagen. Kravet gäller **alla** adminsidor, serveråtgärder och filhämtningar (dagsavslutets bild och PDF, bollplockarfoton, exporter), inte bara menyn. **Slå på först när alla administratörer satt upp tvåfaktor** (annars kan en administratör som tappat telefonen bara nå Mitt konto; en annan administratör kan nollställa). Standard: av. |
| `EMAIL_NOTIFICATIONS_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM` | Mejl om nytt schema, se sist i dokumentet. Standard: av. |
| `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY`, `WEB_PUSH_SUBJECT` | Pushnotiser, se sist i dokumentet. Standard: av. |
| `STORAGE_DIR` | Mapp för uppladdade bilder (standard `.storage`; i Docker `/data/storage`). |
| `SEED_ADMIN_*` | Bara första gången, se punkt 3. Ta bort efteråt. |

`docker-compose.yml` släpper igenom alla variabler i tabellen (tomma eller avstängda som standard); sätt dem i `.env.drift`. En variabel som inte finns med i compose-filen når aldrig appen i containern.

Sätt **aldrig** `DEV_PREVIEW`. Förhandsvisningen och `/dev/**` är avstängda i drift (ger 404) och ska vara det.

## 3. Första start

```bash
npm ci
npm run build
npx prisma migrate deploy          # skapar alla tabeller och integritetsregler
SEED_ADMIN_EMAIL=… SEED_ADMIN_PASSWORD=… SEED_ADMIN_FIRST_NAME=… SEED_ADMIN_LAST_NAME=… npm run db:seed
npm start                           # lyssnar på PORT (standard 3000)
```

Med Docker: `docker compose --env-file .env.drift up -d --build` gör migreringen automatiskt vid start. Kör sedan `db:seed` en gång, eller skapa första administratören på valfritt sätt.

Därefter loggar du in som administratör och gör allt i gränssnittet:
1. **Personal → Ny anställd:** skapa de andra administratörerna (kryssa Administratör) och all personal. Varje person får en personlig kod som visas en gång. De byter lösenord under *Mitt konto*.
2. **Rangens inställningar:** stängningstider (vardag och helg), marginaler, foto och lagringstid för foton. Skriv ut skylten (se punkt 6).

## 4. Uppdatera systemet

1. Ta backup (punkt 7).
2. Hämta ny kod, `npm ci`, `npm run build`, `npx prisma migrate deploy`, starta om.
3. Kontrollera `GET /api/health` (ska svara `{"status":"ok"}`).

Migrationer ändras aldrig i efterhand och raderar aldrig data (se docs/COLLABORATION.md).

## 5. Schemalagda kontroller (cron)

Påminnelser, uteblivna incheckningar, **automatisk stängning av glömda pass**, rensning av gamla positioner och **Golfshops tid från schemat** körs av ett anrop som du schemalägger, till exempel varje kvart:

```bash
curl -fsS -X POST -H "Authorization: Bearer $SWEEP_SECRET" https://golf.example.se/api/internal/sweeps
```

Samma anrop sköter också planeringen och rapporterna:

- **Schemat ska ut:** från den 10:e i en månad påminns Admin om att nästa månads schema ska skickas ut omkring den 15:e (en notis per steg: snart, dags, försenat).
- **Obesvarade pass:** personal som inte svarat på sitt publicerade schema påminns efter två dygn, därefter högst var 48:e timme och högst tre gånger.
- **Önskemål:** personalen uppmanas lämna sina önskemål inför nästa månad (en gång per person och månad, till och med den 15:e).
- **Månadsskiftet:** de första dagarna i en ny månad hämtas föregående månads schemabaserade tid, och Admin får en notis om att månadsrapporten är klar att granska. Inget godkänns eller låses automatiskt.

Kontrollerna körs även när någon öppnar sin panel, men utan cron händer ingenting en natt då ingen öppnar något, och inga påminnelser skickas.

## 6. Skylten med QR-kod och rangens tider

Bollplockarna checkar in och ut genom att scanna **en QR-kod på en skylt** vid rangen (se [BOLLPLOCKARE-INCHECKNING.md](BOLLPLOCKARE-INCHECKNING.md)). Något område eller någon karta behövs inte.

1. Sätt `APP_URL` till den publika https-adressen **innan** skylten skrivs ut (koden i QR-bilden innehåller adressen).
2. Admin: **Bollplockare → Rangens inställningar → Skylt med QR-kod → Skriv ut**. Sätt upp den där bollplockarna ser den, gärna i ögonhöjd och med bra ljus. Byt kod (och skriv ut igen) om en bild av skylten har spridits.
3. Provscanna med en riktig telefon över https: ska öppna sidan, kräva inloggning första gången och sedan visa "vill du checka in?".
4. Fotona sparas i `STORAGE_DIR` och raderas automatiskt efter den tid som är inställd (standard 90 dagar) av de schemalagda kontrollerna (punkt 5). Ta med mappen i backupen.

Rangens öppettider enligt anläggningens webbplats (golfcenterdanderyd.se/pages/oppettider) är mån–fre 10–20 och lör/sön/helgdag 10–19. Tolkningen av tabellen är inte bekräftad: **kontrollera** och ställ in rätt tider under *Rangens inställningar* (svenska helgdagar räknas ut automatiskt, enstaka avvikande dagar läggs in separat).

## 7. Backup och återställning

**Vad som ska med:** (1) databasen och (2) filerna i `STORAGE_DIR` (dagsavslutsbilder, bollplockarnas foton, profilbilder). Utan filerna finns summorna kvar i databasen men bilderna är borta. Revisionsloggen och korrigeringar ligger i databasen och följer med dumpen.

**Skript:** `scripts/backup.sh` tar båda, kontrollerar dem, skriver kontrollsummor (`.sha256`) och rensar gamla (efter att den nya lyckats). Det avbryter med fel om `STORAGE_DIR` är satt men mappen saknas (annars hade bilderna tyst saknats). `scripts/restore.sh` återställer, med `--dry-run` som bara kontrollerar att backupen är hel.

```bash
# Med Docker Compose (databasen nås bara inifrån Docker, därför dumpas den via db-containern och filerna tas ur app-containern):
DOCKER_COMPOSE="docker compose --env-file .env.drift" BACKUP_DIR=/backup scripts/backup.sh
# Utan Docker:
DATABASE_URL=… STORAGE_DIR=/data/storage BACKUP_DIR=/backup KEEP_DAYS=30 scripts/backup.sh
```

Schemalägg med cron (till exempel `15 3 * * *`) och **kopiera `BACKUP_DIR` till en annan plats än servern** (annan maskin eller molnlagring). Hanterade databaser har ofta egna automatiska backuper: kontrollera hur länge de sparas, men de tar inte filerna.

### APP_SECRET: förvaras skilt från backupen

Filerna ligger krypterade (nyckeln härleds ur `APP_SECRET`) och tvåfaktorhemligheterna likaså. `APP_SECRET` finns **aldrig** i backupen och skriptet rör den inte. Det är avsiktligt:

- Ligger `APP_SECRET` bredvid backupen kan den som får tag i backupen läsa allt.
- Tappar du `APP_SECRET` går alla bilder och alla tvåfaktorer inte att läsa efter en återställning (bilderna kan inte räddas, tvåfaktorerna nollställs av en annan administratör).

Förvara den därför i en lösenordshanterare eller ett kassaskåp, **inte** på servern enda stället och inte i samma lagring som backupen, helst på två ställen. Skriv in att den ska finnas när du gör återställningsprovet nedan.

### Återställningsprov (gör det minst en gång innan du litar på backupen, och sedan några gånger per år)

1. Torrkörning: `scripts/restore.sh --dry-run golf-db-….dump golf-files-….tar.gz` (kontrollerar kontrollsumma och att båda går att läsa, ändrar ingenting).
2. Skapa en **tillfällig testdatabas**, aldrig driftdatabasen: `createdb golf_restore_test` (med Docker: `docker compose exec db createdb -U golf golf_restore_test`).
3. Återställ dit: `DATABASE_URL=postgresql://…/golf_restore_test STORAGE_DIR=/tmp/restore-files scripts/restore.sh golf-db-….dump golf-files-….tar.gz`.
4. Kontrollera: antal rader (`select count(*) from "User"; select count(*) from "DailyClosing";`) stämmer med driften, och starta en testinstans av appen mot testdatabasen med **samma `APP_SECRET`** och `STORAGE_DIR=/tmp/restore-files`: logga in och öppna ett gammalt dagsavslut med bild. Syns bilden stämmer både filerna och nyckeln.
5. Ta bort testdatabasen och `/tmp/restore-files`.

**Ärligt om vad som är provat:** `pg_dump` och `pg_restore` fanns inte i utvecklingsmiljön, så skripten är **inte** körda mot en riktig databas. Det som provats är skriptens egen logik (filer tas med, saknad `STORAGE_DIR` ger fel, kontrollsummor upptäcker en skadad dump, torrkörningen ändrar ingenting) med låtsasverktyg i stället för `pg_dump`/`pg_restore`. Läget med Docker Compose (`DOCKER_COMPOSE=…`) är inte provat alls. Gör återställningsprovet ovan innan skarp drift.

## 8. Säkerhet i drift (det som finns och det som du ansvarar för)

Kontrollerat mot ett produktionsbygge (se docs/SAKERHET.md): `/dev` ger 404, cookie är `httpOnly` och `secure` (även när den raderas, som `__Host--cookien` kräver), säkerhetsrubrikerna skickas, interna vägar kräver token, filer och exporter kräver inloggning.

Finns i koden: Argon2id-lösenord, spärr efter fem felaktiga inloggningar, serverkontroll av roll och behörighet vid varje anrop, revisionslogg som inte kan ändras, begränsade cookie-sessioner, säkerhetsrubriker (CSP, HSTS, `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`) i drift, och GPS-simuleringen avstängd.

Du ansvarar för: HTTPS-certifikat, brandvägg (databasen ska inte nås från internet), operativsystemets och Docker-bildens uppdateringar, backuper, och vem som har administratörskonto.

**Tvåfaktor (2FA) för administratörer finns** (engångskoder i en autentiseringsapp, 10 återställningskoder, en annan admin kan nollställa). Varje admin slår på den själv under *Mitt konto* och måste då skriva sitt lösenord (en kapad inloggning ska inte kunna slå på den med en annan telefon). Den är inte tvingande förrän du sätter `REQUIRE_ADMIN_2FA=true` (se avsnitt 2): be alla administratörer slå på den först, och sätt sedan variabeln.

**Inte gjort:** e-post för "glömt lösenord" (en admin skapar en ny kod under personens profil), extern övervakning, och en oberoende säkerhetsgranskning eller penetrationstest. Det senare bör göras före skarp drift.

## 9. Övervakning

`GET /api/health` svarar `ok` när databasen nås (503 annars). Peka en enkel uppetidsövervakare (till exempel en gratistjänst) på den och på startsidan. Loggar skrivs till standardutdata (`docker compose logs app`).

## Beslut som kräver konto, kostnad eller extern tjänst (inte gjorda)

Dessa är medvetet inte byggda, eftersom de kräver en extern tjänst, ett konto eller en kostnad som projektets ägare måste godkänna:

- **Påminnelser före passet utanför appen** (SMS, e-post eller push). Idag finns notiser i appen. SMS kostar per meddelande. Webbpush är gratis men kräver HTTPS i drift och att personalen installerar appen (PWA).
- **E-post vid glömt lösenord.** Kräver en avsändare (SMTP-konto eller e-posttjänst) och en domän. Tills dess återställer en administratör koden (Personal, Ny personlig kod).
- **GPS och platsspårning.** Borttaget: incheckningen sker med QR-kod på en skylt, och ingen plats läses eller sparas.
- **Excel och PDF.** Löneunderlaget exporteras som CSV för svensk Excel (semikolon, decimalkomma, UTF-8). PDF görs med "Skriv ut / PDF" i Godkänn tid & lön. En riktig .xlsx-fil kräver ett extra bibliotek.

## App på hemskärmen och pushnotiser

- Appen är installerbar (manifest + service worker `public/sw.js`). Service workern cachar **inga** sidor eller data, den finns för installation och push. Den registreras bara i drift och på https.
- **Mejl om nytt schema** är av tills `EMAIL_NOTIFICATIONS_ENABLED=true` och en SMTP-server är inställd: `SMTP_HOST`, `SMTP_PORT` (standard 587; 465 ger direkt krypterad anslutning), `SMTP_USER` och `SMTP_PASSWORD` (om servern kräver inloggning) samt `EMAIL_FROM` (t.ex. `Golf Admin <schema@golfcenter.se>`). **Beslut:** vilken SMTP-server (ett vanligt mejlkonto, golfcentrets domän eller en mejltjänst; vissa kostar, godkänn det först). Krypterad anslutning krävs alltid. När Admin publicerar ett schema får varje berörd person ett mejl; det visar inte vilka tider personen jobbar, bara att ett schema är publicerat och en länk (via `APP_URL`) som kräver inloggning. Mejlet skickas strax efter publiceringen, och misslyckade eller missade mejl försöks igen av den schemalagda kontrollen inom 24 timmar. Mejladresser och innehåll skrivs aldrig i loggar. Personalen ser alltid schemat i systemet, med eller utan mejl.
- **Push** är av tills dessa är satta: `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` (skapa med `npx web-push generate-vapid-keys`) och `WEB_PUSH_SUBJECT` (`mailto:` till den som ansvarar). Byt inte nycklarna i onödan: alla enheter måste då slå på notiser igen.
- Varje person slår på notiser per enhet under Mitt konto/Profil. På iPhone krävs iOS 16.4+ och att appen lagts till på hemskärmen.
- Samma notiser som i appen skickas som push, strax efter att de skapats. In- och utklockningar skickas aldrig. Notiser som inte hann gå iväg (t.ex. vid omstart) skickas av den schemalagda kontrollen, men aldrig om de är äldre än en timme.
- Servern skickar bara till kända push-tjänster (Apple, Google, Mozilla, Microsoft). Döda prenumerationer (svar 404/410) tas bort.

## Lokal förhandsvisning (`npm run preview`), inte för drift

Förhandsvisningen har ingen inloggning, så den lyssnar **bara på den egna datorn** (`127.0.0.1`, öppna `http://localhost:3000`), och den lokala databasen likaså. Vill du prova från en telefon på samma wifi: `PREVIEW_LAN=1 DEV_ORIGINS=<datorns IP> npm run preview`. Då kan alla på nätverket öppna appen utan inloggning, och en varning skrivs ut. Använd det bara på ett nät du litar på.
