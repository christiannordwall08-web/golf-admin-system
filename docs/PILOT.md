# Pilot: att prova systemet på riktigt

Detta är en plan, inte ett beslut. Det som står under "Ägaren avgör" är inte avgjort och ska inte gissas.

## Mål

Visa att Golf Admin ger rätt lön och sparar tid för Admin, innan hela personalen går över. Piloten ersätter inte den gamla rutinen förrän den är godkänd.

## Vad är en lyckad pilot

Mätvärdena fylls i av Admin. Gränserna nedan är förslag att ägaren fastställer före start.

| Mätpunkt | Så mäts det | Mål |
|---|---|---|
| Avvikelse mot manuell lön | Räkna samma månad i den gamla rutinen och jämför med systemets underlag, person för person | 0 kr |
| Admintid per månad | Minuter för schema, tidgodkännande och lönefil, före (gamla rutinen) och under piloten | Lägre än före |
| Missade incheckningar (bollplockare) | Antal pass som Admin måste rätta för att någon glömt checka in eller ut | Sjunker varje vecka |
| Dagsavslut | Dagar med golfshoppass utan inskickat avslut | 0 |
| Personalens frågor | Antal gånger någon behöver hjälp med något som guiden förklarar | Sjunker varje vecka |
| Synpunkter | Fråga personalen efter varje månad: vad var krångligt? | Samlas in och åtgärdas |

Piloten är lyckad när alla mål ovan nås under en hel månad, från schema till låst månad och lönefil.

## Steg

1. **Förberedelse:** checklistan nedan är klar.
2. **Golfshop först** (en månad). Golfshops tid kommer från schemat, så det är enklast. Genomgång med personalen, guiden `docs/GUIDE-GOLFSHOP.md` utdelad. Samtidigt kör Admin den gamla lönerutinen och jämför.
3. **Utvärdering:** gå igenom mätpunkterna. Rätta det som var krångligt innan nästa steg.
4. **Bollplockare sedan** (en månad). QR-skylt uppsatt, guiden `docs/GUIDE-BOLLPLOCKARE.md` utdelad, och en genomgång på rangen med alla. Fortsatt jämförelse mot den gamla rutinen.
5. **Beslut:** ägaren avgör om gamla rutinen kan sluta.

## Vem gör vad

| Vem | Gör |
|---|---|
| Ägaren | Beslutar om start, gränser och det som står under "Ägaren avgör" |
| Admin (den som sköter schemat) | Använder systemet dagligen, för den gamla rutinen parallellt, fyller i mätvärden |
| Personalen | Använder guiden, säger till vad som är krångligt |
| Utvecklarna | Rättar fel, svarar på frågor under pilotens första veckor |

## Backa till gamla rutinen

- Under hela piloten körs den gamla rutinen parallellt, så det finns alltid en fungerande lön.
- Går något fel: sluta använda systemet för gruppen, räkna månadens lön på gamla sättet och meddela personalen. Ingen data försvinner, och månadens underlag kan laddas ner som Excel för kontroll.
- Beslut om att backa fattas av ägaren.

## Före pilot (checklista)

- [ ] Backup är tagen **och återställning provad** (se `docs/DRIFT.md`, punkt 7: `scripts/backup.sh`, `scripts/restore.sh`). Nyckeln `APP_SECRET` förvaras skilt från backupen.
- [ ] Hosting vald och uppsatt, i EU, med HTTPS och egen adress (se `docs/HOSTING-FORSLAG.md`). Hälsokontroll `/api/health` övervakas och de schemalagda kontrollerna körs.
- [ ] Extra kod (tvåfaktor) påslagen för alla administratörer, därefter `REQUIRE_ADMIN_2FA=true`.
- [ ] Juridik klar enligt `docs/PERSONALINFORMATION.md` avsnitt 3 (samråd med facket och kollektivavtal, information till de anställda, register över behandlingar, biträdesavtal med hosting, konsekvensbedömning, rutin för utdrag och radering).
- [ ] Personalen finns i systemet med rätt kategori, och alla med tid har anställningsnummer.
- [ ] Ordlistan (`docs/ORDLISTA.md`) och rätt guide utdelad till de som ingår.
- [ ] Skylten med QR-koden uppsatt på rangen (före bollplockarsteget) och provad med en telefon.
- [ ] Mätvärden "före" insamlade från den gamla rutinen.

## Ägaren avgör (inte avgjort här)

- **Lönesystem:** vilket system PAXml-filen ska in i, och om det godtar filen. Inte provat mot något lönesystem.
- **OB och tillägg:** systemet räknar inte OB, raster eller tillägg (se `docs/ARCHITECTURE.md`). Hur de ska hanteras tills vidare, till exempel för hand i lönesystemet.
- **Minderårigas ålder:** vilka åldrar som är aktuella bland bollplockarna och vilka regler (arbetstid, vårdnadshavare) som ska gälla. Arbetstidsregler för unga finns inte i systemet än (se `docs/BOLLPLOCKARE-INCHECKNING.md`).
- **Juridik:** att samråd, information och konsekvensbedömning är gjorda, och vem som är kontaktperson.
- **Gränserna** i tabellen över lyckad pilot, och hur lång pilotperioden ska vara.
