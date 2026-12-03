# Samarbete: grenar, pull requests, ägarskap och migrationer

Två utvecklare, en gemensam applikation. Målet är att kunna arbeta parallellt utan att skriva över varandra.

## Så arbetar vi (kort version)

1. **`main` är den färdiga, gemensamma appen.** Den ska alltid gå att bygga och ha gröna tester. Ingen pushar direkt till `main`.
2. **Varje ny sak görs i en egen kort gren** som utgår från senaste `main`:
   ```bash
   git switch main && git pull
   git switch -c feature/kort-beskrivande-namn
   ```
3. **Små commits** med tydligt "vad och varför". Pusha grenen ofta.
4. **Pull request mot `main`** när det är klart. Fyll i mallen, vänta på grön CI (`.github/workflows/ci.yml`), och låt den andra titta om något gemensamt ändrats (se [Ägarskap](#ägarskap-i-koden)).
5. **Slå ihop med "Squash and merge"** (en commit per sak gör `main` lättläst) och **ta bort grenen** direkt efteråt.
6. **Hämta `main` ofta** i din gren (`git fetch && git merge origin/main`), minst före varje ny funktion och före varje pull request. Då syns konflikter tidigt.

### Namn på grenar

| Prefix | Används till | Exempel |
|---|---|---|
| `feature/` | Ny funktion | `feature/lediga-pass`, `feature/ledighet` |
| `fix/` | Rättning av fel | `fix/swap-notis` |
| `docs/` | Bara dokumentation | `docs/drift-guide` |
| `foundation/` | Större grundarbete som delas av alla | `foundation/etapp-1-grundstruktur` |

### Regler

1. **Ändra inte den andras gren.** Behöver du något från hen: be om en pull request eller hämta det via `main`.
2. **Börja aldrig en ny funktion från en gammal grenversion.** Först `git fetch` och `git switch -c … origin/main`.
3. **Aldrig force push** till `main` eller till någon gren den andra använder. Rebasa inte delade grenar.
4. **En sak per pull request.** Är den stor: dela upp den. Schemaändringar och delade komponenter i egna, små pull requests.
5. **Lös konflikter i din gren**, kör `npm run typecheck && npm run lint && npm test`, och slå sedan ihop. Behåll båda sidornas ändringar när de gäller olika saker (till exempel nya rättigheter, notistyper och menyval) och prova att allt fungerar tillsammans innan du går vidare.
6. **Inga hemligheter, riktiga personuppgifter eller riktig schemadata i git.** Egen data ligger i `.local/` (ignoreras av git).
7. **Radera inte grenar andra använder.** Ta bort din egen gren först när pull requesten är ihopslagen.

### Engångsstädning av GitHub (görs när `main` får sitt första riktiga innehåll)

Fram till 30 november 2026 pekade `main` fortfarande på första commiten och arbetet låg på flera grenar. Så här gör du ordningen enkel:

1. Öppna en pull request från den gren som innehåller allt (till exempel `merge/lediga-pass-test`) mot `main`. Kontrollera att CI är grön och slå ihop med **Merge pull request** (inte squash, så att historiken bevaras).
2. Ta bort de gamla grenarna på GitHub när `main` innehåller allt: `Admin`, `Bollplockare`, `Golfshop`, `feature/lediga-pass`, `foundation/etapp-1-grundstruktur`, `merge/lediga-pass-test`. (Under *Code → Branches → papperskorgen*.) Det går inte att ångra, så kontrollera först att inget ligger kvar bara där.
3. Skydda `main`: *Settings → Branches → Add branch ruleset* för `main` med **Require a pull request before merging** och **Require status checks to pass** (välj CI-jobbet), samt **Block force pushes**.
4. Bjud in alla som ska arbeta i repot under *Settings → Collaborators* med rättigheten **Write**.
5. Alla hämtar sedan nytt: `git fetch --prune && git switch main && git pull`.

## Ägarskap i koden

| Område | Ägare | Regel |
|---|---|---|
| `src/app/admin/**`, `src/app/golfshop/**` | Admin/Golfshop | Fritt, via pull request mot `main` |
| `src/app/bollplockare/**`, `src/modules/bollplockare/**`, `prisma/schema/bollplockare.prisma` | Bollplockare | Fritt, via pull request mot `main` |
| `prisma/schema/*` (övriga), `prisma/migrations/**` | **Gemensamt** | Se [Databasändringar](#databasändringar) |
| `src/domain/**`, `src/server/**` | **Gemensamt** | Pull request mot `main`. Ändra aldrig beteende som den andra bygger på utan att meddela |
| `src/components/ui/**`, `src/components/layout/**` | **Gemensamt** | Samma. Nav-posterna för Bollplockare i `nav-config.ts` ägs av Bollplockare |
| `src/proxy.ts`, `next.config.ts`, `package.json`, `package-lock.json` | **Gemensamt** | Små, separata pull requests |
| `docs/**` | Gemensamt | Uppdatera när du ändrar kontrakt |

**Ägare** är den som i första hand kan området och bör få en förfrågan om granskning när det ändras. **Gemensamt** betyder: gör ändringen i en egen liten pull request mot `main`, beskriv vad som ändras och att den andra påverkas, och
låt den andra hämta `main` innan hen bygger vidare på det.

## Databasändringar

Schemat är uppdelat i en fil per område i `prisma/schema/`. Bollplockare lägger sina modeller i `bollplockare.prisma`
(prefix `Gps*`/`Bollplockare*`/`LoginSlip`), så att era ändringar normalt inte rör samma fil.

1. **Ändra aldrig en migration som redan finns i `main`.** Skapa en ny. (Checksummor används; en ändrad migration stoppar alla andra databaser.)
2. **Additiva ändringar först:** ny tabell, ny kolumn som är valfri eller har standardvärde. Radera inte; markera som utgående och ta bort i senare etapp efter överenskommelse.
3. **Ändring i en gemensam modell** (till exempel ett fält på `Shift` eller `Employee`): egen liten pull request mot `main` med schemaändring, migration, uppdaterad `docs/DATA-MODEL.md` och tester. Den andra hämtar `main` och kör `npm run db:deploy`.
4. **Skapa migration:** `npm run db:migrate -- --name beskrivande_namn`. Kontrollera den genererade SQL-filen. Regler som Prisma inte kan uttrycka (constraints, triggers) skrivs som SQL i migrationen och får ett test i `tests/db/integrity.test.ts`.
5. **Om båda har skapat migrationer parallellt:** behåll båda (de har olika tidsstämplar och ligger i olika mappar). Efter `git merge origin/main`, kör `npm run db:deploy` på en ren lokal databas och `npm test`. Konflikterar de innehållsmässigt: den som mergar sist skapar en ny migration som rättar till det. Skriv inte om en migration som redan delats.
6. **Enum-värden:** lägg bara till nya värden i slutet. `NotificationType` och liknande kan växa utan konflikt.
7. Ny tabell som hör ihop med en anställd ska ha `onDelete: Restrict` (historik raderas inte).

## Pull request-rutin

- Kör lokalt innan du öppnar: `npm run typecheck && npm run lint && npm test && npm run build`.
- Fyll i mallen (`.github/pull_request_template.md`): vad som byggts, vilka tester som körts, och **om något påverkar den andra utvecklaren** (schema, domän, delade komponenter, menyn).
- Uppdatera dokumentationen när du ändrar ett kontrakt (`docs/API-CONTRACTS.md`, `docs/DATA-MODEL.md`) eller lägger till en funktion (`README.md`).
- Slå ihop först när CI är grön och den andra har fått chansen att titta på gemensamma ändringar.
- **Menyn och texterna ska vara enkla för alla** (se CLAUDE.md): enkel svenska, få menyval, och samma ord för samma sak. Lägger du till ett menyval, titta på hela menyn och fråga dig om en ny användare förstår skillnaden mot de andra.
- Nya händelser i revisionsloggen får ett svenskt namn i `src/domain/audit-labels.ts` (ett test kontrollerar det), och nya rättigheter läggs till i `src/domain/roles.ts` med test.

## Testdata

All testdata har `isTestData = true` och e-post på `@demo.test`. Den skapas bara av `npm run db:seed:demo`, som vägrar köra i production eller
mot en databas som inte är lokal. Riktig drift får aldrig innehålla testdata; `npm run db:seed` skapar enbart första administratören.
