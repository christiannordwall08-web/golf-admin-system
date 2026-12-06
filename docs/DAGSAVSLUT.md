# Dagsavslut: lagring, bildkontroll och underlag till redovisningen

## Lagring (krypterad)
- Bilden sparas i `STORAGE_DIR`, **krypterad med AES-256-GCM** (`src/server/crypto/file-encryption.ts`, nyckel härledd ur `APP_SECRET`). Lagringsnyckeln binds in i krypteringen, så en fil som flyttas eller byts ut avslöjas.
- Den som kommer åt disken eller en backup ser bara chiffertext. Bilden når användare bara via inloggade routes: Admin ser alla, personalen bara sina egna.
- Äldre bilder som sparades före krypteringen läses som de är. Byt aldrig `APP_SECRET` (se DRIFT.md).

## Bildkontroll (utan AI)
- När personalen tar bilden mäts skärpan **i webbläsaren** (`src/domain/image-sharpness.ts`, Laplace-varians på en nedskalad bild). Ingen bild skickas någonstans för detta.
- Under gränsvärdet (`BLUR_THRESHOLD`) visas en uppmaning att ta om bilden. Personalen kan ändå skicka den. Då märks avslutet **"Kan vara suddig"** för Admin, i notisen, i PDF:en och i Excel.
- Mätningen är ett råd, aldrig ett stopp, och saknas mätningen (gammal webbläsare) märks inget.

## Underlag till redovisningen
- **PDF per avslut:** `/api/dagsavslut/{id}/pdf` (uppgifter + bilden).
- **Paket per vecka eller månad:** `/admin/dagsavslut/export?vecka=2026-W49` eller `?m=2026-11` (även `?fran=…&till=…`, högst 93 dagar), med `&format=pdf` eller `&format=xlsx`. Snabbval finns överst på sidan Dagsavslut.
  - PDF: sammanställning per dag (summa, saknas, suddig, ej granskat), därefter en sida per avslut med bilden. JPEG och PNG bäddas in, WebP kan inte visas i PDF och anges i text.
  - Excel: "Summa per dag" och "Alla avslut" (vem, när, kommentar, granskning, kontrollsumma).
- Dagens summa är det **senast inskickade** avslutet för dagen. Tidigare inskickningar finns med men märks "ersatt".
- Inget skickas automatiskt ut ur systemet. Admin laddar ner och skickar till redovisningsfirman. Varje hämtning loggas (`DAILY_CLOSING_EXPORTED`).
