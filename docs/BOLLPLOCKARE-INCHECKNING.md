# Bollplockare: schema och incheckning med QR-kod

Det här dokumentet beskriver hur bollplockarfunktionerna fungerar, hur Admin ställer in dem, vad en webbsida inte kan garantera och vad
verksamheten behöver ordna **innan systemet används med riktig personal**.

> **Ändring (dec 2026):** GPS-kontrollen är borttagen. Många bollplockare är minderåriga och en webbsida kan inte spåra någon på ett
> sätt som är både pålitligt och proportionerligt. I stället checkar man in och ut med en **QR-kod på en skylt** vid rangen, och
> visar vid utcheckning **ett foto på den färdiga rangen** och **skriver sitt namn**. Rangens karta och område finns inte längre.
> Äldre pass kan ha gamla GPS-uppgifter (avstånd, pauser); de visas som förut men inget nytt sparas.

## 1. Så fungerar det (kort)

**Bollplockaren**
1. Scannar QR-koden på skylten med mobilkameran, loggar in (varje scanning börjar med en ny inloggning, se sist i dokumentet) och kommer tillbaka automatiskt.
2. Ser "Hej Anna, vill du checka in?" och trycker en gång. Tiden tas från **serverns klocka**. En timer börjar gå.
3. När bollarna är plockade scannar man samma kod igen: "Vill du checka ut? Är alla bollar plockade?"
4. Tar ett **foto på den färdiga rangen** (inga personer i bild; krävs om Admin inte stängt av det) och **skriver sitt för- och efternamn** som intyg. Sedan är man utcheckad.
5. Under *Mina timmar* syns datum och tider. Foto, intyg och ersättning visas i dag bara för Admin (fotot kan personen själv öppna, men ingen sida länkar till det än).

**Admin**
- **Rangens inställningar** (en enda sida): skylten (skriv ut, byt kod), foto på/av, hur länge fotona sparas, namn på skylten, rangens tider och avvikande dagar.
- Varje pass visar *Så vet vi att personen var på plats*: metod, intyg, foto och vittneskontroll. Översikten visar **Arbetar just nu**.
- **Bara godkänd tid ger ersättning.** Admin granskar, godkänner eller rättar som förut.
- **Inloggningslapp:** Admin kan skriva ut en personlig engångs-QR åt en person som inte har e-post eller glömt sin kod (se avsnitt 5).

**Golfshopens personal** som jobbar idag (och Admin) ser på sin startsida vilka bollplockare som är incheckade och kan trycka **Stämmer** eller **Saknas** (vittneskontroll, avsnitt 4).

## 2. Skylten och QR-koden

- Koden är en **slumpad hemlig nyckel** (144 bit) i adressen `<APP_URL>/bollplockare/checka/<nyckel>`. Samma kod används för in- och utcheckning.
- **Koden säger inte vem som scannar.** Det gör inloggningen (mobilen förblir inloggad). Koden säger bara att personen står vid skylten.
- Nyckeln jämförs med konstant tid och skrivs aldrig i loggar. Admin kan **byta kod** (Rangens inställningar → *Byt kod*, med bekräftelse): den gamla slutar fungera direkt och skylten skrivs ut på nytt.
- QR-bilden skapas av systemet självt (`src/lib/qr.ts`, ingen extern tjänst, ingen ny paketberoende). Generatorn är kontrollerad mot en riktig QR-läsare (macOS CoreImage) för alla storlekar som används.
- **`APP_URL` måste vara satt i drift** till den publika https-adressen, annars bygger systemet adressen av förfrågans värd. Skylten måste skrivas ut efter att adressen är rätt.
- En avläsare utanför anläggningen (någon som fotograferar skylten) kan inte checka in ändå: man måste vara **inloggad som bollplockare med ett pass**, tiden gäller bara inom incheckningsfönstret, och Admin ser allt. Byt kod om en bild av skylten läckt.

## 3. Foto och intyg

- Fotot tas med mobilkameran, **förminskas i webbläsaren** till högst 1600 px och skickas som JPEG. Servern **tar bort all metadata** (EXIF/GPS/kommentarer) innan det sparas, kontrollerar att det är en riktig JPEG och högst 4 MB.
- Fotot sparas **privat** (`STORAGE_DIR`), aldrig i en publik mapp, och kan bara öppnas av Admin eller personen själv (`/api/bollplockare/pass/[id]/foto`).
- Det ska visa **rangen, inte personer**. Informationen på skärmen säger det, och Admin kan stänga av fotokravet (då märks passet "Foto saknas" om det ändå saknas).
- Fotona **raderas automatiskt** efter den tid Admin valt (standard 90 dagar, 7–730). Själva passet och intyget finns kvar.
- **Intyget:** personen skriver sitt för- och efternamn; det måste stämma med kontots namn (skiftlägesokänsligt, extra blanksteg spelar ingen roll), annars nekas utcheckningen med en förklaring. Namnet sparas på passet.
- Passet märks för granskning (utan att stoppa utcheckningen) vid: *Foto saknas*, *Mycket kort tid* (< 10 min), *Mycket lång tid* (> 12 h), *Längre än längsta pass*, *Påmind om utcheckning*.

## 4. Vittneskontroll

Ett foto bevisar inte att personen var där hela tiden. Därför kan en **närvarande vuxen** bekräfta i efterhand:
- Golfshopsanställda som har ett **publicerat pass i golfshopen idag**, och Admin, ser incheckade bollplockare och trycker **Stämmer** eller **Saknas**.
- *Saknas* kräver en kort notering. Passet märks då "Närvaro ifrågasatt: …" och alla Admin får en notis. Det är aldrig ett automatiskt löneavdrag: Admin avgör.
- Bara dagens pass (startat sedan i går, pågår eller avslutat för högst 12 timmar sedan) kan kontrolleras av golfshopens personal, inte pass som Admin redan godkänt, pass i en låst månad eller pass där Admin redan gjort en bedömning. Ingen kan kontrollera sitt eget pass (gäller också den som har båda anställningarna).
- Vem som bekräftade och när sparas på passet och loggas i revisionsloggen.
- **Kontrollen är inte vuxen tillsyn.** Den är frivillig och vittnet kan själv vara under 18. Den ersätter inte den tillsyn som krävs för minderåriga.

## 5. Personlig inloggningslapp

För den som saknar e-post, tappat sin kod eller ska komma igång vid skylten. Den som loggat in med lappen och scannar skylten inom 15 minuter behöver inte logga in igen (se sist i dokumentet). Vid nästa scanning (till exempel utcheckningen) krävs en ny inloggning: har personen ingen e-post och kod behövs då en ny lapp.
- Admin trycker **Inloggningslapp** vid personen (Personal → personens sida, eller Bollplockare → Konton), bekräftar och får en QR att **skriva ut**. Koden visas bara då.
- Personen scannar den, ser "Hej Anna!" och trycker **Logga in**. Att bara öppna länken loggar inte in (så att en förhandsvisning i en chatt inte använder upp den).
- Lappen gäller **en gång** och i **3 dygn**. En ny lapp, eller en ny personlig kod, gör den förra ogiltig. I databasen finns bara SHA-256 av koden.
- Aldrig för administratörer (de använder lösenord och tvåfaktor), aldrig för inaktiva eller spärrade konton, aldrig om personen inte längre är anställd.
- Skapande och användning loggas (`LOGIN_SLIP_CREATED`, `LOGIN_SLIP_USED`), utan koden. Lämna lappen personligen. Den som har lappen kan logga in som personen tills den används eller går ut.

## 6. Datamodell (migrationerna `20261203100000_qr_checkin`, `20261203110000_login_slip`)

| Tabell / fält | Innehåll |
|---|---|
| `BollplockareSettings` | Stängningstid, incheckningsmarginal (20 min), påminnelse (120 min), **längsta pass** (180 min), utebliven incheckning (30 min), samt `qrToken`, `qrTokenChangedAt`, `photoRequired`, `photoRetentionDays`, `signName`. |
| `BollplockareSession` | 1:1 med `WorkTimeEntry`: `checkInMethod`/`checkOutMethod` (QR), `attestedName`, foto (`photoKey/Mime/Size/Sha256/DeletedAt`), vittne (`witnessStatus/ById/At/Note`), `needsReview`, `reviewReasons`. Gamla GPS-kolumner finns kvar för äldre pass. |
| `GpsEvent` | Passets historik (append-only). Nya händelser har `{method:"QR"}`. |
| `LoginSlip` | Personliga inloggningslappar (hash, giltighet, använd/ogiltigförklarad). |
| `Shift.openEnded` | Pass utan fast sluttid. `startsAt` = tidigaste incheckning, `endsAt` = slutet på arbetsdygnet. |

`WorkTimeEntry.source` heter fortfarande `GPS` internt för QR-incheckade pass (värdet byts inte, för att inte ändra gamla rader). Databasen skyddar:
en person kan bara ha **en** pågående registrering, utcheckning före incheckning nekas, historiken är append-only, och godkänd tid kräver att utcheckningen ligger i det förflutna.
Tabellerna `GpsWorkArea` och `GpsPause` finns kvar (utgångna, inget nytt skrivs).

Passets tillstånd härleds av `deriveWorkState`: *Schemalagt → Inväntar incheckning → Aktivt → Slutfört → Kräver granskning → Godkänt*, samt *Avbokat*.

## 7. Regler i koden (`src/modules/bollplockare/server/clock.ts`)

- **Serverns klocka är den enda tidskällan.**
- **Incheckning:** inloggad bollplockare med ett publicerat, ej avbokat pass idag, inom incheckningsfönstret (tidigast X min före stängning), dagen inte stängd. Fel ger en tydlig förklaring (`NO_SHIFT`, `TOO_EARLY`, `CLOSED_DAY`, `WINDOW_ENDED`, `CANCELLED`, `NOT_PUBLISHED`, `ALREADY_ACTIVE`, `ALREADY_DONE`, `BAD_CODE`).
- **Utcheckning:** kräver att man är incheckad, rätt kod, rätt namn (`NAME_MISMATCH`) och foto (`PHOTO_REQUIRED`/`INVALID_PHOTO`) om kravet är på. Fotot lagras före databastransaktionen och raderas om den misslyckas.
- **Dubbla anrop** (två flikar, dubbeltryck) ger ett pass respektive ett avslut (radlåsning och unikt index).
- **Glömd utcheckning:** påminnelse efter 2 h (inställbart) till personen och Admin. Passet stängs automatiskt efter **längsta pass** (standard 3 h, 1–24 h), sluttiden sätts till gränsen och aldrig senare, passet märks "Glömd utcheckning" och förblir preliminärt. Avslutet körs av de schemalagda kontrollerna, vid incheckning och när personen öppnar sin panel. Admin rättar med *Korrigera*.
- **Ingen löneeffekt utan godkännande:** bara godkänd tid (`approvedMinutes`) ger ersättning. Registrerad tid = utcheckning − incheckning (− äldre pauser), avrundat en gång till hela minuter. Godkänd tid × den timlön som gällde arbetsdagen. En låst månadsrapport kan inte ändras.
- Pass över midnatt och sommar-/vintertid: tid räknas som skillnad mellan serverns tidpunkter (UTC); passet hör till startdagen.

## 8. Begränsningar (läs detta)

QR + foto + namn gör fusk **synligt och besvärligt**, inte omöjligt:
- Någon som fått en bild av skylten (eller koden) och är inloggad som sig själv kan checka in utan att vara på plats. Skydden: man måste ha ett publicerat pass idag och vara inom incheckningsfönstret, fotot ska visa rangen och Admin ser det, vittneskontroll av vuxen på plats, Admin godkänner **all** tid, och koden kan bytas.
- Ett foto kan vara taget tidigare (galleriet). Webbläsaren ber om kameran; metadata tas bort av integritetsskäl, så ålder på fotot kan inte kontrolleras. Servern sätter själv tiden.
- Man kan lämna rangen efter incheckning. Skydd: vittneskontroll, längsta pass och Admins godkännande.
- Kameran och QR-läsning i vanliga mobilappen kräver **https** i drift.

## 9. Integritet och arbetsrätt: gör detta innan systemet används med riktig personal

Det här är en checklista, inte juridisk rådgivning. Rådgör med jurist/dataskyddsombud.
- **Mindre ingripande än GPS:** ingen plats sparas eller läses. Det som sparas är tid, ett foto på rangen och ett namn som personen själv skriver.
- **Information till personalen** (GDPR art. 13): innan start. Profilsidan visar en kort förklaring; en skriftlig information behövs också. För **minderåriga** bör vårdnadshavare informeras.
- **Samtycke är inte rättslig grund** i anställning (särskilt inte för minderåriga). Rättslig grund är i stället avtalet/rättslig förpliktelse (arbetstidsregistrering, bokföring). Dokumentera avvägningen.
- **Konsekvensbedömning (DPIA)** bör övervägas även utan GPS, eftersom personalen ofta är minderårig.
- **Foton:** ska visa rangen, inte personer. Spara kort tid (standard 90 dagar). Åtkomst bara för Admin och personen själv. Åtkomst loggas inte per visning i dag.
- **Medbestämmande:** kontrollera MBL/kollektivavtal om införandet av ett nytt kontrollsystem.
- **Lagringstid:** arbetstid och löneunderlag enligt bokföringslagen (7 år). Äldre GPS-avstånd/pauser rensas enligt lagringstiden (30 dygn för koordinater).
- **Arbetsmiljö för unga (AFS 2012:3):** gränser för arbetstid, pauser och nattarbete för under 18. Systemet har inget födelsedatum och vet inte vem som är minderårig. Rangens inställningar varnar Admin när stängningstiden gör att bollplockarna arbetar efter 20 eller 22, men ingenting spärras. Vittneskontrollen är inte vuxen tillsyn. **Planerad fas 2** (födelsedatum eller åldersgrupp, varning eller spärr vid sen incheckning, vårdnadshavares kännedom); kontrollera mot lagtexten innan den byggs.
- **Ingen automatisk påföljd** av en avvikelse. Admin granskar.

## 10. Drift

- **Schemalagda kontroller** (påminnelser, uteblivna incheckningar, automatiskt avslut av glömda pass, radering av gamla foton och positioner) körs när Admin eller en bollplockare öppnar sin panel och kan anropas av cron:
  `curl -X POST -H "Authorization: Bearer $SWEEP_SECRET" https://<adress>/api/internal/sweeps` (kräver `SWEEP_SECRET`, minst 24 tecken; annars 404). Kör minst var 15:e minut och minst dagligen för fotoradering.
- Foton och dagsavslut ligger i `STORAGE_DIR` (standard `.storage`): ta med i backup, men radera inte fotona manuellt utan att passet uppdateras (fotoradering sker via rutinen).
- `APP_URL` krävs för att skylten och inloggningslappar ska få rätt adress. Allt om drift, Docker, backup och https: [DRIFT.md](DRIFT.md).

## 11. Testa själv (lokalt)

1. `PORT=3002 npm run preview`, öppna `http://localhost:3002`. Skapa ett testkonto, gå till `/dev` och tryck *Skapa testpass idag*.
2. **Som Admin:** Bollplockare → *Rangens inställningar* → *Skylt med QR-kod*. Under koden finns länken (`/bollplockare/checka/<nyckel>`). Öppnar du den som Admin loggas du inte ut, du kommer bara tillbaka till adminpanelen; öppna den som bollplockare (steg 3, eller i ett privat fönster).
3. **Som bollplockare** (Anställd → Som bollplockare): öppna länken, tryck *Checka in*. Öppna den igen, skriv ditt namn, välj en bildfil (på datorn) eller ta ett foto (på mobilen) och tryck *Checka ut*.
4. Prova också: fel namn (nekas), utan foto (nekas, eller "Foto saknas" om du valt "Hoppa över"), efter *Byt kod* (den gamla länken säger "Koden stämmer inte").
5. **Som Admin:** översikten (*Arbetar just nu*), passets sida (*Så vet vi att personen var på plats*, fotot), godkänn tiden. **Som golfshopsanställd** med pass idag: *Stämmer*/*Saknas* på startsidan.
6. **Inloggningslapp:** Personal → välj person → *Inloggningslapp*, öppna adressen i ett privat fönster och tryck *Logga in*.

### Måste verifieras på en riktig telefon över https
Att mobilkameran öppnar länken från QR-koden, att kamerafrågan och fotot fungerar på iOS och Android, att utskriften av skylten blir läsbar på papper (testa från några meters håll, i dåligt ljus), och att mobilen förblir inloggad mellan in- och utcheckning.

## Inloggning vid scanning (varje gång)

- **Varje scanning börjar med en ny inloggning.** Öppnas skyltens länk (`/bollplockare/checka/<kod>`) med en sessionskaka skickar `src/proxy.ts` vidare till `/login/skanna` (`src/app/login/skanna/route.ts`). Den återkallar sessionen i databasen, tar bort kakan med samma attribut som när den sattes (`Secure` i drift, krävs för `__Host-`-kakan) och skickar till bollplockarnas inloggning. Efter inloggningen kommer personen tillbaka till samma sida med `?inloggad=1`.
- **Undantag:** en anställdinloggning som är yngre än 15 minuter (`SCAN_SESSION_MS`) släpps igenom utan ny inloggning, till exempel direkt efter en inloggningslapp. En adminsession loggas aldrig ut av skyltens länk.
- **Inloggningen från en scanning är kortlivad** (`SCAN_SESSION_MS`, 15 minuter). Trycker personen inte på **Checka in** är hen därefter utloggad. Öppnar incheckningen först efter det visar sidan när personen ska komma tillbaka och scanna igen, i stället för att räkna ner. Har inloggningen gått ut när personen trycker, leds hen till inloggningen och tillbaka till skylten.
- **Checka in gör den till en vanlig inloggning** (`extendSession`, 14 dagar). Vid utcheckning gäller samma sak som vid incheckning: scanna, logga in, fyll i, checka ut.
- **Lokalt förhandsvisningsläge:** inloggningen visar förnamn, efternamn och PIN-kod och släpper in vad som helst (ett testkonto skapas eller återanvänds, och ett testpass läggs in). Den finns inte i drift.
