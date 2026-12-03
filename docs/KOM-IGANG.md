# Kom igång på din egen dator

Den här guiden är för dig som vill **se hela systemet och köra det lokalt** (en egen localhost), till exempel en ny person i teamet.
Allt körs på din dator. Inget skickas någonstans, och du behöver varken Docker, en installerad databas eller något lösenord.

## 1. Installera (en gång)

- **Node.js 22 eller nyare** (ladda ner från nodejs.org). Kontrollera med `node -v`.
- **Git**.

## 2. Hämta koden

```bash
git clone https://github.com/christiannordwall08-web/golf-admin-system.git
cd golf-admin-system
git checkout Golfshop
```

Branchen `Golfshop` innehåller hela systemet (Admin, Golfshop och Bollplockare). Se [COLLABORATION.md](COLLABORATION.md) för vilken branch som är vems.

## 3. Installera och starta

```bash
npm install
npm run preview
```

`npm run preview` startar en lokal databas, skapar tabellerna, lägger in **påhittad testdata** och startar appen i förhandsvisningsläge (utan inloggning).
Öppna adressen som skrivs ut i terminalen, oftast `http://localhost:3000` (är porten upptagen väljer Next.js nästa lediga, till exempel 3001).
Första starten tar någon minut. Ctrl+C stoppar allt.

> Du behöver **inte** göra `cp .env.example .env` för `npm run preview`. Det behövs bara om du kör `npm run dev` själv.

## 4. Det här ser du

1. Första gången: **Skapa ditt konto**. Skriv bara förnamn och efternamn. Kontot blir administratör och anställd i både Golfshop och Bollplockare.
2. Växlaren nere till höger byter mellan **Admin**, **Anställd Golfshop** och **Anställd Bollplockare** med samma person.
3. `/login` visar den riktiga inloggningssidan: först **Admin eller Anställd**, sedan arbetsplatsen (golfshop, bollplockare eller båda).

| Del | Vad du kan prova |
|---|---|
| **Admin** | Översikt, personal och löner, schema (dra ett namn till en dag, standard 11.00–15.00), passbyten, ledighet (svara på ansökningar, se krockar), dagsavslut, justering av enskild person i en låst månad |
| **Admin → Bollplockare** | Vem som arbetar just nu, Rangens inställningar (skylt med QR-kod, foto, tider), planering, arbetstid och rapporter (CSV), korrigeringar, inloggningslappar |
| **Golfshop** | Mitt schema, vem jobbar (kollegors schema), ledighet, mina timmar, passbyten, dagsavslut med bild och dagens summa |
| **Bollplockare (mobil)** | Checka in och ut genom att scanna QR-koden på skylten (foto och namn vid utcheckning), vem jobbar, ledighet, mina timmar, passbyten |

### Testa QR-incheckningen utan att stå vid skylten

1. Gå till `/dev` och tryck **Skapa testpass idag** (passet gäller bara idag, tryck igen en annan dag).
2. Som **Admin**: Bollplockare → *Rangens inställningar* → *Skylt med QR-kod*. Länken under koden går att öppna direkt på datorn.
3. Som **Anställd → Som bollplockare**: öppna länken, tryck *Checka in*. Öppna den igen, skriv ditt namn, välj en bildfil och tryck *Checka ut*.
4. Titta på resultatet som **Admin**: *Arbetar just nu*, passets sida (*Så vet vi att personen var på plats*), Notiser och Godkänn tid och lön.

Hela teststegen och tekniken står i [BOLLPLOCKARE-INCHECKNING.md](BOLLPLOCKARE-INCHECKNING.md).

## Samma bild som alla andra i teamet

Alla som kör `npm run preview` utan egna filer i `.local/` får **samma påhittade testdata**: 4 anställda i Golfshop och 5 som bollplockare (som verksamheten),
med timlön och testschema för innevarande och nästa månad, Det är den gemensamma utgångspunkten när ni utvecklar tillsammans.
Varje dator har sin **egen** databas. Det ni provar lokalt syns inte hos någon annan, och ni delar kod via GitHub, inte data.

## Jobba tillsammans

1. **Skrivåtkomst:** repots ägare lägger till dig på GitHub (Settings → Collaborators → Add people, behörighet *Write*). Du måste acceptera inbjudan.
2. **Hämta senaste innan du börjar:** `git fetch` och `git merge origin/Golfshop` (eller `main` när den är uppdaterad).
3. **Jobba på en egen branch** från `Golfshop` (`git checkout -b feature/golfshop-…`), gör små commits och kör `git push -u origin feature/golfshop-…`.
4. **Pull request** mot `Golfshop` (eller `main`) när det är klart. Den andra tittar på den, hämtar den och provar den på sin localhost.
5. Bollplockare-delen (`src/app/bollplockare/**`, `src/modules/bollplockare/**`) har egen ägare. Ändrar du där, säg till först. Allt står i [COLLABORATION.md](COLLABORATION.md).

## Egen data

Allt du ser första gången är påhittat. Vill du se egna personer och pass lägger du en JSON-fil i mappen `.local/` (se README, avsnittet *Egen schema- och personaldata*).
Mappen ignoreras av git och **repot är publikt**, så riktiga namn, löner och scheman får **aldrig** committas.

## Kommandon du kommer använda

| Kommando | Vad det gör |
|---|---|
| `npm run preview` | Startar allt för att titta och prova |
| `npm test` | Alla tester (startar en egen engångsdatabas) |
| `npm run typecheck` och `npm run lint` | Typ- och kodkontroll |
| `npm run build` | Produktionsbygge |

## Om något går fel

| Problem | Lösning |
|---|---|
| `node -v` visar lägre än 22 | Installera en nyare Node.js |
| Porten för databasen (5433) är upptagen | Stäng det som använder den, till exempel en tidigare `npm run preview` som fortfarande körs |
| Sidan visar gamla fel efter ett byte av branch | Stoppa servern, kör `npm install` och starta om `npm run preview` |
| Du vill börja om med tom databas | Stoppa servern och ta bort mappen `.pgdata/` (den ligger i git-ignore) |

## Arbeta vidare

- Skapa en **egen branch** från `Golfshop` (till exempel `feature/golfshop-…`) och öppna en pull request. Pusha inte till någon annans branch.
- Kör `npm run typecheck && npm run lint && npm test` innan du öppnar en pull request.
- Läs [COLLABORATION.md](COLLABORATION.md) för ägarskap och regler för databasändringar.
