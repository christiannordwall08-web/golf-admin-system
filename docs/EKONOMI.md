# Ekonomi: översikt och regelbaserade rapporter

Sidan **Ekonomi** (`/admin/ekonomi`, bara Admin) visar per vecka eller månad:

- **Omsättning** = dagens summa i dagsavsluten (senast inskickade per dag).
- **Lönekostnad** = timlön för arbetad tid: godkänd tid ger godkänd ersättning, annan avslutad tid räknas preliminärt (registrerad tid × timlön). Semesterersättning 12 % visas separat. Fast månadslön och arbetsgivaravgifter ingår inte.
- **Planerad lönekostnad** är en **prognos**: publicerade golfshoppass som ännu inte har registrerad tid räknas enligt schemat (passets tid minus obetald rast × timlön). Golfshopens tid registreras i efterhand, så mitt i månaden är det här den största delen. Prognosen visas för sig och ingår inte i lönekostnaden för registrerad tid.
- **Jämförelse med perioden före** görs för **lika många dagar**: för en pågående period jämförs dagarna som gått med samma antal dagar i perioden före, och lönekostnaden jämförs inklusive prognosen på båda sidor.
- **Lön av omsättningen** (andelen) räknas bara på **dagar med dagsavslut**: lönekostnaden (inklusive prognos) de dagarna delat med omsättningen. Dagar utan avslut skulle annars ge för hög andel.
- Saknade dagsavslut, diagram per dag och tolv månader bakåt.
- **Rapporten** är fasta regler i `src/domain/economy.ts` (`buildObservations`, gränser i `RULES`), ingen AI. Samma siffror ger alltid samma text. Rapporten skrivs ut eller sparas som PDF med Skriv ut.

Vinst mot inköpspris saknas här. Vinst, kostnader och jämförelser per verksamhetsdel finns på sidan Statistik, se docs/STATISTIK.md.
