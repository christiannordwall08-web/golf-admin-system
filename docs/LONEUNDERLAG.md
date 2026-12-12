# Löneunderlag: semesterersättning och PAXml

Bygger på den låsta månaden (`MonthlyPayrollReport` + `PayrollReportLine`, se `src/server/services/payroll.ts`). Bara godkänd tid ger ersättning (CLAUDE.md regel 15).

## Månadens rutin (Godkänn tid och lön)

Tre steg som sidan visar som en checklista: 1) **tiden läggs in av sig själv**, 2) Admin godkänner, 3) Admin stänger månaden när den är slut.
- **Golfshopens tid** är schemat och läggs in automatiskt så fort passet är slut: `maybeRegisterScheduledTime` körs när någon öppnar Admins tid och lön, översikten eller personalens Mina timmar (högst en gång per minut), och den schemalagda kontrollen (`/api/internal/sweeps`) gör samma sak i drift. Det finns ingen knapp för det. Bollplockarnas tid kommer när de checkar ut.
- **Godkännande** görs fortfarande av Admin (bara godkänd tid ger ersättning): knappen godkänner det som ser rätt ut, resten (bollplockarpass som kräver granskning) granskas för hand.
- **Stänga månaden** går först när månaden är slut och alla tider är godkända eller korrigerade (`lockPayrollMonth`). Reglerna för vad som är nästa steg står i `src/domain/payroll-month.ts`.

## Semesterersättning 12 %

- Timanställda får semesterersättning enligt procentregeln: **12 % på ersättningen** (`src/domain/payroll-export.ts`, `holidayPayOre`, heltal i ören, avrundat till närmaste öre).
- Excel-bladet "Summa per person" har kolumnerna *Semesterersättning 12 % (kr)* och *Totalt inkl. semesterersättning (kr)*, räknat på ersättning + justeringar. CSV:n och bladet "Pass" har en sista kolumn per rad.
- Beloppen är en **kontroll**. Lönesystemet räknar semesterersättningen själv när timmarna läses in, så den ska inte läggas in två gånger. Ändras procentsatsen (t.ex. i ett kollektivavtal) ändras `HOLIDAY_PAY_PERCENT`.

## PAXml-export

- `/admin/rapporter/export?m=ÅÅÅÅ-MM&format=paxml` (länk på Godkänn tid och lön och i Arkivet). Bara för **låst** månad och bara för Admin (`worktime:approve`); exporten loggas som `PAYROLL_EXPORTED` (antal personer och dagar, inga namn).
- Formatet är PAXml 2.2, `LÖNIN`, med tidtransaktioner: en `<tidtrans>` per anställningsnummer och dag, `tidkod` `ARB` (ändras med `&kod=…`), timmar med två decimaler. Filen innehåller inga namn och inga belopp; lönesystemet räknar lön med sina egna timlöner.
- Varje person med godkänd tid måste ha **anställningsnummer i lönesystemet** (Personal → person → Hantera). Saknas något visas vilka personer det gäller och ingen fil skapas.
- **Justeringar efter låsningen följer inte med** (de finns i Excel/CSV). Annars kan samma timmar komma in två gånger om filen läses in igen.

## Inställning i lönesystemet (t.ex. Fortnox Lön)

1. Lägg in samma anställningsnummer i appen som i lönesystemet.
2. Kontrollera att löneartens tidkod för arbetad tid motsvarar `ARB` (eller exportera med den kod lönesystemet använder) och att lönearten tillåter kalenderregistrering/import av tidtransaktioner.
3. Importera filen under lönesystemets PAXml-import och kontrollera timmarna mot Excel-filen innan lönen körs.
