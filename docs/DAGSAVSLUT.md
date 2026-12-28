# Dagsavslut: lagring, bildkontroll och underlag till redovisningen

## Lagring (krypterad)
- Bilden sparas i `STORAGE_DIR`, **krypterad med AES-256-GCM** (`src/server/crypto/file-encryption.ts`, nyckel härledd ur `APP_SECRET`). Lagringsnyckeln binds in i krypteringen, så en fil som flyttas eller byts ut avslöjas.
- Den som kommer åt disken eller en backup ser bara chiffertext. Bilden når användare bara via inloggade routes: Admin ser alla, personalen bara sina egna.
- Äldre bilder som sparades före krypteringen läses som de är. Byt aldrig `APP_SECRET` (se DRIFT.md).

## Bilden på vägen in
- **Nedskalning i webbläsaren:** bilden skalas ned till högst 2500 px på längsta sidan och sparas som JPEG innan den skickas (`src/lib/image-resize.ts`).
- **Metadata rensas på servern:** plats, telefonmodell och annan metadata tas bort ur JPEG-filen innan den sparas, och därmed innan den kan hamna i en export.
- **HEIC (iPhones eget format) tas inte emot.** Personalen får ett begripligt meddelande: ta bilden direkt med kameran i appen, eller spara den som JPEG.
- **Rättelse med samma bild:** samma bild med samma summa samma dag är en dubblett och nekas. Samma bild med en annan summa är en rättelse av en felskriven summa; den märks "Rättad summa" i notisen till Admin.

## Bildkontroll (utan AI)
- När personalen tar bilden mäts skärpan **i webbläsaren** (`src/domain/image-sharpness.ts`, Laplace-varians på en nedskalad bild). Ingen bild skickas någonstans för detta.
- Under gränsvärdet (`BLUR_THRESHOLD`) visas en uppmaning att ta om bilden. Personalen kan ändå skicka den. Då märks avslutet **"Kan vara suddig"** för Admin, i notisen, i PDF:en och i Excel.
- Mätningen är ett råd, aldrig ett stopp, och saknas mätningen (gammal webbläsare) märks inget.

## Underlag till redovisningen
- **PDF per avslut:** `/api/dagsavslut/{id}/pdf` (uppgifter + bilden).
- **Paket per vecka eller månad:** `/admin/dagsavslut/export?vecka=2026-W49` eller `?m=2026-11` (även `?fran=…&till=…`, högst 93 dagar), med `&format=pdf` eller `&format=xlsx`. Snabbval finns överst på sidan Dagsavslut.
  - PDF: sammanställning per dag (summa, saknas, suddig, ej granskat), därefter en sida per avslut med bilden. JPEG och PNG bäddas in, WebP kan inte visas i PDF och anges i text.
  - Ersatta avslut får en sida med uppgifterna men **ingen bild** (de räknas inte i summan). När bilderna i paketet nått **60 MB** bäddas inga fler in; sidan säger då att bilden finns i appen eller i avslutets egen PDF.
  - Excel: "Summa per dag" och "Alla avslut" (vem, när, kommentar, granskning, kontrollsumma).
- Dagens summa är det **senast inskickade** avslutet för dagen. Tidigare inskickningar finns med men märks "ersatt".
- Inget skickas automatiskt ut ur systemet. Admin laddar ner och skickar till redovisningsfirman. Varje hämtning loggas (`DAILY_CLOSING_EXPORTED`).
