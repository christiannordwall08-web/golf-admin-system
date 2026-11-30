# Testmånaden: en hel arbetsmånad som körs på några sekunder

`tests/sim/month.test.ts` spelar **oktober 2026** dag för dag genom de riktiga tjänsterna (samma kod som webbsidorna anropar) med en simulerad klocka. Allt är påhittat. Den körs som en del av `npm test` (ca 10 sekunder) och faller om något avviker.

## Vilka som är med

| Roll | Personer |
|---|---|
| Administratörer som också jobbar i golfshopen på vardagar | Adam, Berit, Cesar (Cesar har fast lön) |
| Timanställd i golfshopen, vardagar | Dan |
| Golfshop, **bara helger** | Elis, Filip, Greta |
| Bollplockare | Hjalmar, Ida, Jonas, Klara, Love, och Maja som anställs mitt i månaden |

## Vad som spelas

- **Före månaden:** konton och personliga koder, inloggning, behörighetsgränser, arbetsområde, stängningstider (vardag 20.00, helg 19.00), stängd dag och avvikande tid.
- **Löst schema:** vardagar roterar, helger roterar bland de tre helgpersonerna, en vecka kopieras, två bollplockare per dag, publicering och godkännande.
- **Varje dag:** automatiska kontroller, golfshopens dagsavslut och adminens granskning, bollplockarnas incheckning och utcheckning (positionen kontrolleras vid båda). Scenarier: utcheckning utanför området (sluttid och förklaring, och att admin rättar sluttiden), utcheckning med dålig eller saknad GPS, två flikar samtidigt, för tidig och fjärran incheckning, utebliven incheckning, **glömd utcheckning** (automatiskt avslut vid längsta pass, och admin som avslutar själv).
- **Händelser:** byte av lösenord, passbyten (ta mitt pass, pass mot pass, öppen förfrågan, ändringsbegäran, nekat och avböjt), sjukanmälan med ersättare, nyanställning, lönehöjning mitt i månaden, avslutad anställning med omfördelade pass, andra arbetsplats, spärrat konto och ny kod.
- **Månadsslut:** hämta golfshopens tid från schemat, godkänn, granska, **lås månaden**, kontrollräkna lönen oberoende av systemet, CSV-export, öppna igen med anledning och lås på nytt.
- **Insyn och integritet:** ingen ser mer än den ska, revisionsloggen innehåller inga koder, inga positioner finns kvar efter utcheckning, ingen är dubbelbokad.

Resultatet skrivs som en rapport (sökvägen skrivs ut; styr med `SIM_REPORT`): vad som fungerar, vad som är fel och vad som bör bli bättre.

## Titta på månaden i webbläsaren

Kör månaden mot en egen lokal databas (namnet **måste** sluta på `_sim`, så att den aldrig kan köras mot något annat) och lämna datan kvar:

```bash
npm run db:dev                                   # i en terminal: lokal PostgreSQL
# skapa databasen golf_sim och migrera den, sedan:
SIM_DATABASE_URL=postgresql://golf:golf@localhost:5433/golf_sim npx vitest run tests/sim/month.test.ts
DATABASE_URL=postgresql://golf:golf@localhost:5433/golf_sim DEV_PREVIEW=1 npm run dev
```

Alla konton får lösenordet `sim-losenord-2026` (t.ex. `adam@sim.test`, `dan@sim.test`, `hjalmar@sim.test`). Dessutom läggs kommande pass (26 nov till 13 dec) in så att passbyten går att prova.
