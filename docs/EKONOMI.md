# Ekonomi: översikt och regelbaserade rapporter

Sidan **Ekonomi** (`/admin/ekonomi`, bara Admin) visar per vecka eller månad:

- **Omsättning** = dagens summa i dagsavsluten (senast inskickade per dag).
- **Lönekostnad** = timlön för arbetad tid: godkänd tid ger godkänd ersättning, annan avslutad tid räknas preliminärt (registrerad tid × timlön). Semesterersättning 12 % visas separat. Fast månadslön och arbetsgivaravgifter ingår inte.
- **Lön av omsättningen**, saknade dagsavslut, diagram per dag och tolv månader bakåt.
- **Rapporten** är fasta regler i `src/domain/economy.ts` (`buildObservations`, gränser i `RULES`), ingen AI. Samma siffror ger alltid samma text. Rapporten skrivs ut eller sparas som PDF med Skriv ut.

Vinst mot inköpspris saknas här. Vinst, kostnader och jämförelser per verksamhetsdel finns på sidan Statistik, se docs/STATISTIK.md.
