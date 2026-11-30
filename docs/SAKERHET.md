# Säkerhetsgenomgång (egen, före skarp drift)

Det här är **en egen genomgång**, inte en oberoende granskning eller ett penetrationstest. Den visar vad som kontrollerats och vad som återstår. Gjord mot ett produktionsbygge (`next build` + `next start`, november 2026).

## Kontrollerat mot ett körande produktionsbygge

| Kontroll | Resultat |
|---|---|
| `/dev` och `/dev/gps` (förhandsvisning och GPS-simulering) | 404 |
| `/admin`, `/golfshop`, `/notiser/…`, `/admin/rapporter/export` utan inloggning | Omdirigeras till inloggningen |
| Dagsavslutsbilder (`/api/dagsavslut/…/bild`) utan inloggning | 401 |
| `/.env`, `/.local/…`, `/prisma/…` | 404 |
| `POST /api/internal/sweeps` utan token / fel token / rätt token | 403 / 403 / 200 (utan `SWEEP_SECRET` är vägen avstängd) |
| `GET /api/health` med och utan databas | `{"status":"ok"}` (200) / `{"status":"error"}` (503) |
| Säkerhetsrubriker | `Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` (kamera och plats bara för egen sida) |
| Sessionscookie | `httpOnly`, `secure` i drift, `sameSite=lax` |
| Ingen `X-Powered-By` | Ja |

## Finns i koden (och testas av testsviten)

Argon2id-lösenord, spärr av kontot efter fem felaktiga inloggningar, serverkontroll av roll vid varje sida, Server Action och route, åtkomst bara till egna data för personal, revisionslogg som inte kan ändras, sessioner som avslutas vid ändrad behörighet eller e-post, månadslåsning av löneunderlag, formelskydd i CSV-exporten, och att all tid beräknas på servern.

## Det som återstår (rangordnat)

1. **Oberoende granskning eller penetrationstest** före skarp drift. Den här genomgången ersätter inte det.
2. ~~Skydd mot många inloggningsförsök från samma adress~~ **Finns nu** i appen (20 felaktiga försök per 15 minuter och anslutning), men bara bakom en betrodd proxy (`TRUST_PROXY=true`), och räknaren ligger i serverns minne. Komplettera gärna med en gräns i proxyn.
3. ~~**Tvåfaktorsinloggning (2FA)**~~ **Finns nu** för administratörer (se nedan). Den kan göras **obligatorisk** för alla administratörer med `REQUIRE_ADMIN_2FA=true`. Återstår: QR-kod vid uppsättningen (idag skriver man in nyckeln manuellt, eftersom QR kräver ett extra bibliotek).
4. **E-post för glömt lösenord.** Idag återställer en administratör koden. Det är säkert men kräver att någon admin finns tillgänglig.
5. **Uppdateringar:** håll Node, Docker-bilden och beroenden uppdaterade (`npm audit`), och databasen bakom brandvägg.
6. **Åtkomstlogg för visning** av personuppgifter. Ändringar loggas, men inte varje visning av en profil.
7. **Positionen kan förfalskas** av den som styr sin telefon. Skyddet är att admin godkänner all tid och att utcheckning utanför området kräver förklaring och granskning.

## Att tänka på i drift

- Säkra och begränsa administratörskonton. Alla administratörer ser alla löner.
- Databasen ska aldrig nås från internet.
- Backuper innehåller personuppgifter: spara dem krypterat eller åtkomstbegränsat.

## Tvåfaktor (TOTP) för administratörer

- Engångskoder med sex siffror från en autentiseringsapp (RFC 6238, testad mot standardens egna testvärden). Inga externa tjänster eller beroenden.
- Slås på av administratören själv under *Mitt konto*: hemligheten visas en gång, aktiveras först när en riktig kod bekräftats, och då visas 10 återställningskoder (en gång).
- Hemligheten lagras krypterad (AES-256-GCM, nyckel härledd ur `APP_SECRET`). Återställningskoder lagras bara som SHA-256-hashar. Ingen hemlighet eller kod skrivs i revisionsloggen.
- Inloggning i två steg: lösenord, sedan kod. Ingen session skapas före koden. Steget mellan är en signerad utmaning som går ut efter 5 minuter.
- Fel kod räknas som felaktig inloggning (spärr efter fem). En kod kan inte användas två gånger, inte ens samtidigt.
- Förlorad telefon: återställningskod, eller en annan administratör nollställer (personens inloggningar avslutas). Att stänga av kräver lösenord och kod.
- Saknas `APP_SECRET` i drift vägrar systemet både att slå på tvåfaktor och att släppa in konton som har den. Det hoppar aldrig över tvåfaktorn.
- Gäller admininloggningen. Samma konto som anställd (golfshop/bollplockare) loggar in som vanligt och får inte adminåtkomst den vägen.
