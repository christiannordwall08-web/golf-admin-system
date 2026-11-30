# Bollplockare, schemaläggning och positionskontrollerad tidsregistrering

Det här dokumentet beskriver hur bollplockarfunktionerna fungerar tekniskt, hur Admin ställer in dem, vad webbläsaren inte kan garantera,
och vad verksamheten behöver ordna **innan positionskontrollen används med riktig personal**.

> **Ändring (nov 2026):** positionen kontrolleras nu bara **vid incheckning och utcheckning**. Den löpande spårningen under passet, de automatiska
> pauserna och livekartan är borttagna. Äldre pass kan fortfarande ha pauser (de visas och kan ogiltigförklaras), men nya pass får inga.

## 1. Sammanfattning

- Bollplockarna har **ingen fast sluttid**. Arbetet utgår från driving rangens stängningstid och slutar när bollarna är plockade.
  Admin lägger in *vem och vilka dagar*, aldrig en sluttid.
- Bollplockaren **checkar in själv** tidigast X minuter före stängning (standard 20) och **checkar ut själv**. Allt avgörs på servern.
- **Checka in** kräver att man är på golfanläggningen: webbläsarens GPS läses **en gång** när man trycker, och positionen måste vara inom det
  **polygonbaserade arbetsområdet** plus en **säkerhetsmarginal** (standard 40 m).
- **Checka ut** läser positionen en gång till. På plats: klart. Utanför området (eller osäker/saknad position): utcheckningen går ändå att göra,
  men man måste ange **när man slutade** och en **kort förklaring**, och passet märks **Kräver granskning**.
- **Glömmer man att checka ut** stängs passet automatiskt efter **längsta pass** (standard 3 timmar), vid den gränsen och aldrig senare,
  och märks "Glömd utcheckning". Tiden kan alltså aldrig bli orimligt lång.
- Admin ser vem som är incheckad och sedan när, vem som kanske glömt, och vilka pass som kräver granskning. Ingen realtidsposition.
- Tiden lagras i `WorkTimeEntry` (`source = GPS`) som all annan lönegrundande tid. Admin granskar, godkänner eller korrigerar. **Bara godkänd tid ger ersättning**,
  så arbetsgivaren betalar aldrig ut en orimlig tid automatiskt.

## 2. Datamodell (migrationerna `20261125100000…` till `20261125140000…`)

| Tabell | Innehåll |
|---|---|
| `BollplockareSettings` | En rad: stängningstid (20.00), incheckningsmarginal (20 min), högsta GPS-osäkerhet (50 m), "gammal mätning" (120 s), lagringstid för äldre positioner (30 dygn), påminnelse "fortfarande incheckad" (120 min), **längsta pass** (180 min), utebliven incheckning (30 min). Kolumnerna `verificationSeconds` och `returnHysteresisMeters` finns kvar men används inte längre. |
| `BollplockareDayOverride` | Avvikande stängningstid eller stängd dag för ett datum. |
| `GpsWorkArea` | En rad: polygoner (JSON, lista av ringar med `[lat,lng]`) och säkerhetsmarginal i meter. |
| `BollplockareSession` | 1:1 med `WorkTimeEntry`. Positionsstatus och **avstånd** vid in/utcheckning (aldrig koordinater i nya pass), `needsReview`, `reviewReasons`. |
| `GpsPause` | Bara äldre pass: pauser från tiden före ändringen (start, slut, avstånd, ogiltigförklaring). Skapas inte längre. |
| `GpsEvent` | Passets historik (append-only): incheckning, utcheckning (med angiven sluttid när den gjorts utanför området). Innehåller aldrig koordinater. |
| `Shift.openEnded` | Pass utan fast sluttid. `startsAt` = tidigaste incheckning, `endsAt` = slutet på arbetsdygnet (06.00 nästa morgon, max 16 h), **inte** en arbetad sluttid. |
| `ShiftSwapRequest.kind/counterShiftId` | Passbyten: `DIRECT`, `OPEN`, `EXCHANGE`, `CHANGE`. |
| `WorkTimeCorrection.detail` | Före/efter för incheckning, utcheckning och paus vid korrigering. |

Databasen skyddar själv: en person kan bara ha **en** pågående GPS-registrering (partiellt unikt index), utcheckning före incheckning nekas,
historiken är append-only, inställningar och område har giltighetsintervall, och godkänd GPS-tid kräver att utcheckningen ligger i det förflutna.

### Passets tillstånd
Härleds av `deriveWorkState` ur sparade fakta: *Schemalagt → Inväntar incheckning → Aktivt → Slutfört → Kräver granskning → Godkänt*, samt *Avbokat*
(*Geografiskt pausat* finns kvar för äldre pass).

## 3. Hur positionskontrollen fungerar

Webbläsaren läser positionen **en gång** när man trycker *Checka in* eller *Checka ut* och skickar den till servern (`clockInAction`, `clockOutAction`).
Servern bedömer den i `assessPosition` (`src/modules/bollplockare/domain/tracking.ts`), en ren funktion som är testad i `tests/unit/bollplockare-tracking.test.ts`:

1. **Serverns klocka är den enda tidskällan.** Klientens tidsstämpel används bara för att avgöra om en mätning är *gammal* (> 120 s).
2. **Osäkra mätningar** (noggrannhet sämre än gränsen, gammal mätning, ogiltiga värden) är aldrig "utanför": de bedöms som `UNRELIABLE`.
3. **Zoner** (`classifyPosition`, avstånd mäts från områdets *yttersta kant*, aldrig från en mittpunkt):
   - `INSIDE`: inom polygonen. `MARGIN`: utanför kanten men inom marginalen. Båda räknas som **på plats**.
   - `OUTSIDE`: utanför marginalen **och hela mätfelet ryms utanför** (`avstånd − noggrannhet > marginal`). Annars räknas det som marginalzon.
4. **Incheckning:** måste vara på plats. Utanför, osäker eller saknad position avvisas med en tydlig förklaring.
5. **Utcheckning:** på plats går igenom direkt. Annars svarar servern `END_TIME_REQUIRED`: personen anger när hen slutade (klockslag, inte i framtiden, efter incheckningen, högst längsta pass efter incheckningen) och en förklaring (minst 3 tecken).
   Utcheckningen registreras då vid den **angivna** tiden, märks "Kräver granskning" med orsakerna *Utcheckad utanför området (X m)* / *med osäker position* / *utan position*,
   *Angiven sluttid HH.MM, utcheckning gjord HH.MM* och *Förklaring: …*. Admin ser både tiderna och förklaringen och godkänner eller rättar. Ingen tid betalas ut förrän Admin godkänt den.
6. **Inga koordinater sparas.** Bara avstånd från gränsen och noggrannhet.

### Robusthet
| Situation | Hantering |
|---|---|
| Dålig GPS vid utcheckning (inomhus, dålig mottagning) | Utcheckningen avvisas utan sluttid. Personen kan gå ut på rangen och försöka igen, eller ange sluttid och förklaring. |
| GPS saknas / nekad åtkomst | Incheckning går inte (platsåtkomst krävs). Utcheckning: se ovan. |
| Ingen internetuppkoppling | Klienten visar tydligt att det inte går att checka in/ut just nu. Tiden sparas först när servern fått utcheckningen. |
| Webbläsaren stängs / sidan laddas om | Tillståndet läses från servern. Timern räknas från incheckningstiden som servern sparat. |
| Flera flikar/enheter | Radlåsning på sessionen och unikt index: dubbel incheckning ger ett pass, dubbel utcheckning ett avslut. |
| "Fortfarande incheckad" | Efter 120 min (inställbart) visar panelen en tydlig varning med klockslaget då passet stängs automatiskt, och personen och Admin får en notis (en gång). |
| Glömd utcheckning | Passet stängs automatiskt efter längsta pass. Se nedan. |
| Pass över midnatt / sommar-vintertid | Tid räknas som skillnad mellan serverns tidpunkter (UTC). Passet hör till startdagen. Testat över båda tidsbytena. |

### Glömd utcheckning

En bollplockare som inte checkar ut skulle annars bli kvar som "pågående" för alltid: passet kan inte godkännas, månaden kan inte låsas och personen kan inte checka in nästa dag (databasen tillåter ett öppet pass åt gången). Därför:

- **Påminnelse** efter 2 timmar (inställbart) till personen och Admin.
- **Automatiskt avslut vid längsta pass** (standard 3 timmar, inställbart 1–24 h under Rangens tider), eller när arbetsdygnet är slut: sluttiden sätts till **gränsen** (incheckning + längsta pass) och aldrig senare.
  Passet märks "Glömd utcheckning" och förblir preliminärt. Personen och Admin notifieras. Avslutet körs av de schemalagda kontrollerna, när personen checkar in och när hen öppnar sin panel, så ett glömt pass hindrar aldrig nästa.
- **Admin rättar** sluttiden som vanligt med Korrigera, eller avslutar själv ett öppet pass vid en bekräftad sluttid (`endOpenWorkEntry`).
- Den som är **på plats** och checkar ut efter längsta pass får aldrig sin tid kapad: passet märks bara "Längre än längsta pass" för granskning.
- Ingen löneeffekt sker utan godkännande: bara godkänd tid ger ersättning.

### Golf Center Danderyds område och öppettider

Rangen finns inritad i OpenStreetMap (way **81657070**, `golf=driving_range`, "275 m driving range with 59 places"), inritad av frivilliga efter flygbild. Den är en **utgångspunkt** (8 hörn, ca 35 000 m², ca 274 × 258 m):
`npm run db:import-area -- --osm-way 81657070 --margin 40 --close-time 20:00 --weekend-close-time 19:00` lägger in den i den lokala databasen (och `npm run preview` läser in `.local/omrade/*.json` om den lokala databasen saknar område).
Skriptet vägrar köra mot en icke-lokal databas; i drift klistrar eller ritar Admin området i gränssnittet. **Kontrollera området på kartan och på plats** (gå längs gränsen med *Testa position*) och rita om vid behov: bollplockarnas faktiska arbetsyta kan skilja sig från rangens inritade yta.
Öppettiderna (mån–fre 10–20, lör/sön/helgdag 10–19) kommer från anläggningens webbplats (golfcenterdanderyd.se/pages/oppettider) men tolkningen av tabellen är inte bekräftad. **Kontrollera dem** under Rangens tider.

## 5. Tidsregistrering och lön

Registrerad tid = (utcheckning − incheckning) − pauser, avrundat en gång till hela minuter. Exempel: in 19.45, ut 21.32, paus 5 min → total 107 min, registrerat 102 min (1 h 42 min).
Bara godkänd tid (`approvedMinutes`) ger ersättning: godkänd tid × den timlön som gällde arbetsdagen. En låst månadsrapport kan inte ändras.

## 6. Begränsningar i webbversionen (läs detta)

Systemet är en webbsida, inte en app. Positionskontrollen kräver bara att sidan är öppen och skärmen tänd **i det ögonblick man trycker**, så skärmlås och bakgrundsstrypning spelar ingen roll under passet. Det som gäller:

- **HTTPS krävs i drift:** webbläsare ger bara position på en säker adress (https), och frågar om tillåtelse. Tillåt plats för sidan i webbläsarens inställningar.
- **Position kan förfalskas** av en användare som styr sin enhet (platsimitation). Servern kan inte avgöra om en mätning är äkta. Skydden (serverns klocka, osäkra mätningar avvisas, Admins granskning och godkännande av all tid) minskar misstag och gör avvikelser synliga, men stoppar inte avsiktlig manipulation.
- **Ingen kontroll mellan in- och utcheckning:** man kan lämna anläggningen efter incheckning. Skyddet är att utcheckning utanför området kräver sluttid och förklaring, att passet då kräver granskning, att passet stängs vid längsta pass och att **Admin godkänner all tid**.
- **Mätfel:** GPS kan vara ungefärlig inomhus. Därför finns säkerhetsmarginalen, och en osäker mätning är aldrig "utanför".

Tillförlitlig kontinuerlig spårning (om verksamheten skulle vilja ha det senare) kräver en **native-app**. Den ingår inte.

## 7. Integritet och arbetsrätt: gör detta innan GPS används med riktig personal

Platsuppgifter om anställda är personuppgifter. Det här är en checklista, inte juridisk rådgivning. Rådgör med jurist/dataskyddsombud och läs IMY:s vägledning om övervakning av anställda.

- **Ändamål och rättslig grund** (GDPR art. 6): beskriv varför platsen kontrolleras (rätt registrerad arbetstid) och varför det är nödvändigt och proportionerligt. Överväg mindre ingripande alternativ.
- **Konsekvensbedömning (DPIA, art. 35)** bör göras. Systematisk övervakning av anställda är en typisk anledning.
- **Information till personalen** (art. 13): innan start. Appen visar en kort förklaring på profilsidan, men en skriftlig information/policy behövs.
- **Fackliga och medbestämmande:** i Sverige kan MBL (information/förhandling) och kollektivavtal kräva samråd innan system för platsövervakning införs. Kontrollera detta med arbetsgivarorganisation/fack.
- **Register över behandlingar (art. 30)** och eventuella personuppgiftsbiträden. OpenStreetMap-brickor hämtas från tredje part när Admin ser kartan (Admins IP-adress syns för den tjänsten, inga personuppgifter om bollplockarna skickas).
- **Lagringstid:** nya pass sparar **inga koordinater** (bara avstånd från gränsen och noggrannhet vid in- och utcheckning). Koordinater i äldre pauser raderas efter lagringstiden (30 dygn, ställbart). Ingen rörelsehistorik sparas. Se till att rutinen körs (se nedan).
- **Åtkomst:** Admin ser vem som är incheckad, när, och avståndet från gränsen vid utcheckning utanför området. Ingen position visas på karta. Åtkomst till pass loggas inte per visning i dag; det kan läggas till om verksamheten kräver det.
- **Ingen automatisk påföljd:** en positionsavvikelse ger aldrig automatiskt löneavdrag eller utbetalning. Admin granskar och godkänner. Behåll den ordningen.
- **Rätt till insyn och rättelse:** den anställde ser sina egna pass och kan begära rättelse hos Admin.

## 8. Drift

- **Schemalagda kontroller** (påminnelser, uteblivna incheckningar, automatiskt avslut av glömda pass, radering av gamla positioner) körs när Admin eller en bollplockare öppnar sin panel och kan dessutom anropas av en cron-tjänst:
  `curl -X POST -H "Authorization: Bearer $SWEEP_SECRET" https://<adress>/api/internal/sweeps` (kräver `SWEEP_SECRET`, minst 24 tecken; annars 404). Kör minst en gång per kvart, och minst dagligen för att rensa positioner.
- Filer (dagsavslut) ligger i `STORAGE_DIR` (standard `.storage`). Se `.env.example`.
- Samma cron-anrop hämtar också **Golfshops tid från schemat** (avslutade pass de senaste 40 dagarna). Allt om drift, Docker, backup och HTTPS: [DRIFT.md](DRIFT.md).

## 9. Testa själv (lokalt, utan att vara på golfbanan)

1. `npm run preview`, öppna `http://localhost:3000` (eller den port som visas). Skapa ett testkonto (bara för- och efternamn).
2. Gå till **/dev/gps**: testområdet skapas automatiskt när du skapar ditt konto (om inget område finns); tryck *Skapa testpass idag*. Testpasset får en stängningstid 15 min fram, så incheckning är öppen nu.
3. Logga in som Anställd → *Som bollplockare* (eller *Öppna som bollplockare*). Under klockan finns **GPS-simulering** (endast i förhandsvisningen): välj *Inom området*, tryck *Checka in*.
4. Välj *Utanför*, tryck *Checka ut* och bekräfta: du får frågan "När slutade du?" och anger klockslag och förklaring. Prova också *Dålig noggrannhet* och *Ingen GPS-signal* (utcheckningen avvisas), och sedan *Inom området* (går igenom).
5. Titta sedan som Admin: **Bollplockare** (incheckade nu, pass som kräver granskning, notiser i klockan), **Godkänn tid & lön** och passets sida (godkänn/korrigera).
6. Simuleringen finns bara när `DEV_PREVIEW=1`, `NODE_ENV=development` och databasen är lokal. Hela `/dev` ger 404 i drift, och simuleringspunkterna returneras aldrig av servern utanför förhandsvisning.

### Måste verifieras på en riktig telefon
Webbläsarens platsdialog och noggrannhet (iOS och Android), mottagning på golfbanan (träd, byggnader), och att området ritat på kartan stämmer med verkligheten (gå längs gränsen och använd *Testa position*).
