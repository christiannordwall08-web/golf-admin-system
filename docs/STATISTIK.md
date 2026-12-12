# Statistik (`/admin/statistik`, bara Admin)

Ekonomisk överblick för ledningen: omsättning, vinst, kostnader och marginal per period, tre diagram (golfshoppen, rangen, hela verksamheten),
jämförelser, bästa och sämsta dagar och historiska dagsavslut. Allt räknas **vid varje sidvisning** ur riktiga data. Det finns ingen sparad kopia av
några siffror, så ett nytt eller korrigerat dagsavslut syns direkt (sidan hämtar om sig själv var 30:e sekund) och inget kan räknas två gånger.
Reglerna står i `src/domain/statistics.ts` (ren kod, testad i `tests/unit/statistics.test.ts`), datahämtningen i `src/server/services/statistics.ts`.

## Vad siffrorna bygger på
- **Dagsavslut** (`DailyClosing`): dagens summa är det senast inskickade avslutet per dag (kvittot visar hela dagen hittills). Ett korrigerat avslut är ett nytt inskick som ersätter det förra.
- **Uppdelning ur kvittot** (valfria fält som personalen fyller i): `shopSalesOre` + `rangeSalesOre` (ska bli dagens summa) och `vatOre` (moms som ingår). Avslut utan uppdelning räknas i totalen men inte per verksamhetsdel, och märks. Äldre avslut saknar uppdelning.
- **Lönekostnad**: arbetad tid × timlön per verksamhetsdel, samma beräkning som sidan Ekonomi (`laborByDate`). Fast månadslön och arbetsgivaravgifter ingår inte.
- **Kostnader** (`OperatingCost`): tabell och tjänst (`addOperatingCost`, `voidOperatingCost`) för varuinköp och övriga kostnader per månad och verksamhetsdel, utan moms. Sidan har inget formulär för dem (det togs bort på begäran), så utan en annan källa till kostnader kan vinsten inte räknas och visas som "Kan inte beräknas". Rader raderas aldrig, de stryks.
- **Säsong** (`StatisticsSetting`): förval 1 april till 31 oktober. Tjänsten `saveSeason` kan ändra datumen, men sidan har inget formulär för det. Utanför säsong visas senast avslutade säsong.

## Regler
- **Omsättning** visas utan moms när moms finns på alla avslut i perioden och i jämförelseperioden, annars med moms och märkt så. Moms på verksamhetsdelarna fördelas i proportion till försäljningen (kvittot anger bara total moms).
- **Vinst** = omsättning utan moms − lönekostnad − registrerade kostnader (månadens kostnad fördelas lika per kalenderdag). Den räknas bara när allt krävs: moms på alla avslut, kostnader för varje månad och verksamhetsdel, inga saknade dagsavslut, och för en verksamhetsdel även uppdelning på avsluten. Annars visas "Kan inte beräknas" med skälen, aldrig en gissning.
- **Saknat dagsavslut** = passerad dag med publicerade golfshoppass men utan avslut. Markeras i listan, i diagrammen (röd prick) och i en varning.
- **Jämförelse**: en pågående period jämförs med lika många dagar i perioden före (idag mot samma veckodag förra veckan, vecka mot förra veckan, månad mot förra månaden, säsong mot förra säsongen, eget intervall mot lika lång period före). Grön och röd visar bättre och sämre; för kostnader är en ökning röd.
- **Diagram**: dag för dag upp till 62 dagar, därefter vecka för vecka. En dag utan avslut ritas som ett uppehåll, aldrig som noll.

## Behörighet
`statistics:read` och `statistics:manage` finns bara hos Admin (`src/domain/roles.ts`). Sidan kräver `requireAdminArea()`, tjänsterna kontrollerar behörighet först, och Server Actions använder `requirePermission("statistics:manage")`. Det finns inga öppna API-vägar för siffrorna. Ändringar av kostnader och säsong (via tjänsterna) loggas i revisionsloggen.
