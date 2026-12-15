# Löneunderlag: semesterersättning och PAXml

Bygger på den låsta månaden (`MonthlyPayrollReport` + `PayrollReportLine`, se `src/server/services/payroll.ts`). Bara godkänd tid ger ersättning (CLAUDE.md regel 15).

## Timlön, låsning och justeringar

- **Godkänd tid behåller sin timlön.** Vid godkännandet sparas timlönen på registreringen (`WorkTimeEntry.payRateId`). Ändras timlönen efteråt gäller den nya bara tid som godkänns senare; Admin får veta hur många redan godkända pass som behåller den gamla och korrigerar dem om den nya ska gälla (en korrigering godkänner på nytt med timlönen som gäller då).
- **En ny timlön får inte gälla i en låst månad.** Den gäller tills vidare, så ingen låst månad från och med datumet får finnas. Fel i en låst månad rättas med en justering.
- **Låsning:** först hämtas Golfshop-pass som saknar registrering från schemat (annars blir ett glömt pass obetalt utan varning). Låsningen vägras sedan om någon registrering pågår eller inte är godkänd, om en rapport om extra tid väntar på svar eller om någon med timlön saknar timlön för dagen; det som hindrar listas.
- **En låst månad exporteras med de belopp som frystes vid låsningen** (`PayrollReportLine`), även om timlönen ändrats efteråt.
- **Extra tid efter låsning** godkänns som en justering i den låsta rapporten (samma som Admin kan göra för hand), så att personen ändå får tiden.

## Semesterersättning 12 %

- Timanställda får semesterersättning enligt procentregeln: **12 % på ersättningen** (`src/domain/payroll-export.ts`, `holidayPayOre`, heltal i ören, avrundat till närmaste öre).
- Excel-bladet "Summa per person" har kolumnerna *Semesterersättning 12 % (kr)* och *Totalt inkl. semesterersättning (kr)*, räknat på ersättning + justeringar. CSV:n och bladet "Pass" har en sista kolumn per rad.
- Beloppen är en **kontroll**. Lönesystemet räknar semesterersättningen själv när timmarna läses in, så den ska inte läggas in två gånger. Ändras procentsatsen (t.ex. i ett kollektivavtal) ändras `HOLIDAY_PAY_PERCENT`.

## PAXml-export

- `/admin/rapporter/export?m=ÅÅÅÅ-MM&format=paxml` (länk på Godkänn tid och lön och i Arkivet). Bara för **låst** månad och bara för Admin (`worktime:approve`); exporten loggas som `PAYROLL_EXPORTED` (antal personer och dagar, inga namn).
- Formatet är PAXml 2.2, `LÖNIN`, med tidtransaktioner: en `<tidtrans>` per anställningsnummer och dag, `tidkod` `ARB` (ändras med `&kod=…`), timmar med två decimaler. Filen innehåller inga namn och inga belopp; lönesystemet räknar lön med sina egna timlöner.
- Timmarna **avrundas per person**, inte per dag: dagarna fördelas på hundradels timmar så att personens summa blir hens totala tid avrundad till två decimaler (samma som i Excel). Exporttidpunkten i huvudet (`<datum>`) är **Stockholms lokaltid** utan tidszon, som PAXml förväntar sig.
- Varje person med godkänd tid måste ha **anställningsnummer i lönesystemet** (Personal → person → Hantera). Saknas något visas vilka personer det gäller och ingen fil skapas.
- **Justeringar efter låsningen följer inte med** (de finns i Excel/CSV). Annars kan samma timmar komma in två gånger om filen läses in igen.

## Inställning i lönesystemet (t.ex. Fortnox Lön)

1. Lägg in samma anställningsnummer i appen som i lönesystemet.
2. Kontrollera att löneartens tidkod för arbetad tid motsvarar `ARB` (eller exportera med den kod lönesystemet använder) och att lönearten tillåter kalenderregistrering/import av tidtransaktioner.
3. Importera filen under lönesystemets PAXml-import och kontrollera timmarna mot Excel-filen innan lönen körs.
