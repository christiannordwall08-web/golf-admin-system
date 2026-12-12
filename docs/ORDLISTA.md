# Ordlista

Ett ord för en sak, överallt i texten som personalen och Admin läser. Använd orden i den vänstra kolumnen. Orden i den högra kolumnen ska inte användas för samma sak.
Gäller bara visad text: kod, databasnamn och adresser behåller sina namn (till exempel `GpsEvent`, `source = GPS`, `/admin/passbyten`).

## Schemat

| Använd | Betyder | Använd inte |
|---|---|---|
| **Utkast** | Ett pass eller schema som bara Admin ser ännu. | förslag, oskickat |
| **Publicerat** | Personalen kan se passet. | utskickat, skickat för godkännande |
| **Bekräfta** (om personalen) | Personen säger att hen kan jobba passet. Knappen heter "Jag kommer". | godkänna (en anställd godkänner aldrig ett schema) |
| **Fastställt** | Admin har låst schemat för månaden. Ändringar går via passbyte. | slutgiltigt, låst schema |
| **Passbyte** | Någon byter eller lämnar ifrån sig ett pass. Menyn heter "Passbyten". | byta pass, byta eller ta pass, förfrågan om pass |
| **Lediga pass** | Pass som Admin lagt ut och som någon kan ta. | öppna pass (i texten till personalen) |
| **Önskemål och ledighet** | Dagar man vill jobba eller inte kan, och ansökan om ledighet. | önskemål & ledighet, ledighet och önskemål |

## Tid och lön

| Använd | Betyder | Använd inte |
|---|---|---|
| **Godkänn tid och lön** | Menyn och sidan där Admin godkänner tid. Skriv alltid "och", aldrig "&". | godkänn tid & lön |
| **Registrerad tid** | Tid som personen själv har checkat in och ut (bollplockare) eller som kommer från schemat (golfshop). Ger ingen lön än. | preliminär tid (använd bara "preliminär" i tabellens statusrad) |
| **Godkänd tid** | Tid som Admin har godkänt. Bara den ger lön. | attesterad |
| **Låst månad** | Månaden är klar för lön: ingen tid kan godkännas eller ändras. Admin kan låsa upp den med en anledning. | stängd månad, stängd för lön |
| **Stängd** | Bara om rangen: "Rangen är stängd" (en dag eller klockslag). | låst (om rangen) |

## Rangen och incheckning

| Använd | Betyder | Använd inte |
|---|---|---|
| **Checka in / checka ut** | Bollplockaren scannar QR-koden på skylten. | klocka in/ut, in- och utklockning |
| **QR-kod / skylt** | Kod på skylten vid rangen. Koden säger inte vem du är, inloggningen gör det. | GPS, position, plats (GPS används inte och ingen plats sparas) |
| **Rangen** | Driving rangen och bollplockarna. Menyn "Rangen" har flikarna Idag, Planera dagar, Skylt och Inställningar. | Bollplockare och "Rangens inställningar" som två menyval |
| **Dagsavslut** | Bild på kassans avslut för dagen (golfshop) och summan. | kassarapport, kassaavslut |

## Konton

| Använd | Betyder | Använd inte |
|---|---|---|
| **Inloggning för Admin / för anställda** | De två sätten att logga in. | Admin-inloggning, Anställd-inloggning |
| **Mitt konto** | Lösenord och extra kod för Admin (och golfshop). Bollplockare: "Min profil". | |
| **Extra kod (tvåfaktor)** | Engångskod från telefonen vid inloggning. | |

## Datum och tid i texten

Två format, inget annat (se `src/domain/date-format.ts`):

- **Korta, i listor, tabeller och notiser:** `ons 9 dec`. Med år bara när det inte är innevarande år: `ons 9 dec 2025`.
- **Långa, i rubriker och löpande text:** `onsdag 9 december 2026`.
- **Klockslag:** `13.47` (punkt, 24 timmar).
- **Månad:** `december 2026` (liten bokstav i löpande text, versal bara först i en rubrik).
- ISO (`2026-12-09`) används bara i filer och mellan system (Excel, PAXml, filnamn), aldrig i texter som personer läser.

## Färger

- Golfshop = grön. Rangen (bollplockare) = blå. Summa eller totalt = neutral grå. Se `src/components/ui/entity-colors.ts`.
- Röd betyder fel, brist eller något som måste åtgärdas, aldrig "lägre än förra gången".
- En primär (fylld grön) knapp per vy: det som är nästa steg. Export och nedladdning är sekundära.
- Filter och flikar använder `pillClass` i `src/components/ui/pill.tsx`.

## Enklare ord

| Svårt | Skriv i stället |
|---|---|
| Intyg, intyga | Skriv ditt namn så vi vet att det är du |
| Preliminär | Inte godkänd än |
| Kräver granskning | Behöver kollas av dig |
| Ej bekräftat | Du har inte svarat än |
| Läge (status) | Status |
| Månadslåsning, löneunderlag | Lås månaden, underlag till lön |
| Tvåfaktor | Extra kod från telefonen |
| tkr, mn | tusen kr, miljoner |
| Push | Meddelanden i telefonen |
| Arbetskategori | Plats (Golfshop eller Rangen) |
