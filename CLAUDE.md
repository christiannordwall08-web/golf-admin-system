# Golf Admin System – instruktioner för Claude

Två utvecklare arbetar parallellt i detta repository, båda med Claude. Läs **docs/COLLABORATION.md** innan du ändrar något
som delas (databasschema, `src/domain`, `src/server`, `src/components/ui`).

## Absoluta regler

1. **Pengar är heltal i ören**, aldrig flyttal. Använd `src/domain/money.ts`.
2. **Tid:** tidpunkter lagras som UTC (`timestamptz`), kalenderdatum som Stockholm-datum (`@db.Date`). Använd `src/domain/time.ts`.
   Räkna aldrig dag/månad med `new Date().getDate()` eller liknande.
3. **Två inloggningar, behörighet på servern, alltid:** `requireAdminArea()` (adminpanelen) och `requireEmployeeArea(kategori)` (anställdpanelen) i layouts OCH sidor,
   `requirePermission()` i Server Actions och
   Route Handlers, och `can(actor.role, …)` i tjänster. Att dölja en knapp är aldrig skydd. Behörighetsmatrisen finns på ett ställe:
   `src/domain/roles.ts`.
4. **Namn kommer alltid från personalregistret** (`Employee`) via relation, aldrig hårdkodade eller kopierade.
   Varje pass/registrering/rad som visas för Admin ska kunna visa vem som är ansvarig.
5. **Ansvarig person ≠ ursprunglig person.** `Shift.assignedEmployeeId` (får timmarna) skiljer sig från `Shift.originalEmployeeId`
   (oföränderlig). Ersättning följer `WorkTimeEntry.employeeId`.
6. **Skilj på** schemalagd, preliminär, godkänd och korrigerad tid. Framtida pass är aldrig genomförda eller godkända.
7. **Ändringar loggas:** skriv till `AuditLog` via `writeAudit(tx, …)` i samma transaktion som ändringen. Aldrig lösenord eller
   onödiga personuppgifter i loggen.
8. **Ingen testdata i produktion.** Testdata har `isTestData = true` och skapas bara av `prisma/seed-demo.ts`.
9. **Ändra aldrig en migration som redan finns i `main`.** Skapa en ny. Tabeller/kolumner raderas inte, de utgår.
10. **En session har en inloggningstyp** (`ADMIN` eller `EMPLOYEE`). Använd `session.user.actingRole` (sessionens roll) för behörigheter, aldrig `session.user.role`
    (kontots åtkomstnivå). Personal-läsfrågor tar `userId` från sessionen och avgränsar själva (`src/server/queries/self.ts`).
11. **Tid i databasen:** skapa `PrismaClient` bara via `createPrismaClient()` (tvingar UTC-session). Annars lagras tidpunkter fel om databasens tidszon inte är UTC.
12. **Ingen riktig personal- eller schemadata i git** (repot är publikt). Egen data ligger i `.local/` (ignoreras) och importeras med `npm run db:import`.
13. **Förhandsvisningsläget** (`DEV_PREVIEW`, `src/server/dev-preview.ts`, `/dev/**`) får aldrig utökas så att det kan nå riktiga användare eller köras utanför lokal utveckling.
    Lägg aldrig `DEV_PREVIEW` i `.env`. Rör inte spärrarna utan att uppdatera `tests/unit/dev-preview.test.ts`.
14. **Bollplockare och QR-incheckning** (se docs/BOLLPLOCKARE-INCHECKNING.md): ingen GPS och ingen platsspårning, aldrig (många är minderåriga); in- och utcheckning sker med skyltens QR-kod
    (koden säger inte VEM, inloggningen gör det); serverns klocka är enda tidskällan; skyltens nyckel och inloggningslappar visas/lagras aldrig i klartext i loggar;
    foton visar rangen (inte personer), får aldrig ligga i en publik mapp, har metadata borttagen, öppnas bara av Admin eller ägaren och raderas efter inställd tid;
    ett glömt pass stängs vid längsta pass (aldrig senare); en avvikelse är aldrig ett automatiskt löneavdrag eller en automatisk utbetalning. `WorkTimeEntry.source = GPS` är ett historiskt namn för QR-pass.
15. **Löneunderlag:** bara godkänd tid (`approvedMinutes`) ger ersättning. Golfshops tid är schemat (`WorkTimeEntry` med källa `SCHEDULE`, bara anställda med timlön). En låst månad
    (`MonthlyPayrollReport`, `payroll.ts`) kan inte godkännas eller korrigeras; öppna den igen med anledning. Rörelser i personal, löner och behörighet går via `employee-admin.ts`/`accounts.ts`
    (revisionslogg utan personuppgifter, inloggningar avslutas när behörighet eller e-post ändras, minst en administratör måste alltid finnas).
16. **Rangens tider hör hemma i databasen** (Admin ställer in dem under Rangens inställningar), aldrig i koden.
17. **Tvåfaktor** (`src/server/auth/totp.ts`, `services/two-factor.ts`): hemligheter lagras bara krypterade och visas aldrig igen, aldrig i loggar; sessionen skapas först efter andra steget;
    saknas `APP_SECRET` i drift vägras inloggning för konton med tvåfaktor (hoppa aldrig över den). Ändra inte kryptering eller utmaning utan att uppdatera `tests/unit/totp.test.ts` och `tests/db/two-factor.test.ts`.
18. **Schemaförslag och schemaflöde** (`domain/schedule-suggest.ts`, `services/schedule-suggest.ts`, `services/schedule-flow.ts`): förslaget lägger bara in UTKAST och publicerar, fastställer eller notifierar aldrig själv; det gäller bara de anställda Admin valt (`Employee.inScheduleSuggestions`), en grupp i taget (golfshop eller bollplockare; bollplockarnas pass följer rangens öppettider och stängda dagar föreslås aldrig); det använder ingen extern AI-tjänst och skickar inga personuppgifter ut ur systemet. Påminnelser är de enda automatiska handlingarna och Admin bestämmer alltid.
19. **Extra tid och rast** (`services/overtime.ts`, `domain/time-rules.ts`): extra tid läggs till först när Admin godkänner den, i en öppen månad; en ny rastregel ändrar aldrig redan registrerad tid; en låst månad ändras bara med justeringar.
20. Påstå inte att något fungerar förrän det är testat. Kör `npm run typecheck && npm run lint && npm test` innan du säger "klart".

## Next.js 16 är inte den Next.js du känner till

Läs relevant guide i `node_modules/next/dist/docs/` innan du skriver Next-specifik kod (se `AGENTS.md`). Några val i detta projekt:

- `cacheComponents` är **av** (se docs/ARCHITECTURE.md). All sidrendering är dynamisk.
- `middleware.ts` heter nu `proxy.ts`. Den gör bara en optimistisk kontroll, inte säkerhet.
- Lägg **aldrig** en `loading.tsx` i `src/app/` eller bredvid en layout som gör auth-kontroll (omdirigeringar blir då HTTP 200
  i stället för 307). Använd `LoadingState` i en `loading.tsx` per funktionsområde, under layouten.
- Server Actions: validera indata med Zod, hämta användaren på servern, returnera felmeddelanden på svenska.

## Mönster att följa

- Ny affärsregel → ren funktion i `src/domain/` + enhetstest i `tests/unit/`.
- Ny databasregel som Prisma inte kan uttrycka → ny migration med SQL + test i `tests/db/integrity.test.ts`.
- Ny tjänst → följ `src/server/services/pay-rates.ts`: `actor` in, behörighet först, transaktion, revisionslogg, `AppError`-fel.
- Gränssnitt → använd `src/components/ui/`. Tomt tillstånd: `EmptyState`. Fel/info: `Notice`. Laddning: `LoadingState`.
- Gränssnittstext är svenska. Kod, identifierare och commit-meddelanden är engelska eller svenska, men konsekvent per fil.

## Kommandon

`npm run typecheck` · `npm run lint` · `npm test` · `npm run db:dev` (lokal PostgreSQL) · `npm run db:migrate` · `npm run dev`
