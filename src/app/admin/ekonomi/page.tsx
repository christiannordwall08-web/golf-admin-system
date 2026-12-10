import { AlertTriangle, CheckCircle2, CircleDollarSign, Info, Percent, Wallet } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { BarChart } from "@/components/charts/bar-chart";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { PrintButton } from "@/components/ui/print-button";
import { StatCard } from "@/components/ui/stat-card";
import { changePercent, formatShortKr, laborShare, withHolidayPay } from "@/domain/economy";
import { formatSek } from "@/domain/money";
import { monthPeriod, nextPeriod, parsePeriodParams, periodQuery, previousPeriod, weekPeriod } from "@/domain/report-period";
import { stockholmDateOf } from "@/domain/time";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { getEconomyOverview } from "@/server/services/economy";

export const metadata: Metadata = { title: "Ekonomi" };

/** Kronor utan ören för axlar och stora tal ("12 300 kr"). */
const kr = (ore: number) => `${Math.round(ore / 100).toLocaleString("sv-SE")} kr`;
const shortKr = formatShortKr;

export default async function EconomyPage({ searchParams }: { searchParams: Promise<{ vecka?: string; m?: string; fran?: string; till?: string }> }) {
  const session = await requireAdminArea();
  const sp = await searchParams;
  const now = new Date();
  const period = parsePeriodParams(sp, now);
  const o = await getEconomyOverview(getDb(), toActor(session), period, now);
  const share = laborShare(o.current.laborOnClosingDaysOre, o.current.revenueOre);
  // Pågående period: jämför med lika många dagar i perioden före, aldrig med en hel period.
  const change = (pick: (t: typeof o.current) => number) => {
    if (!o.comparison) return "Perioden har just börjat";
    const ch = changePercent(pick(o.comparison.current), pick(o.comparison.previous));
    return ch === null ? "Inget att jämföra med" : `${ch > 0 ? "+" : ""}${ch} % mot ${o.comparison.partial ? `samma ${o.comparison.days} dagar perioden före` : "perioden före"}`;
  };
  const totalLabor = o.current.laborOre + o.current.plannedLaborOre;
  const today = stockholmDateOf(now);
  const isWeek = period.kind === "week";
  const dayLabel = (d: string) => (isWeek ? ["mån", "tis", "ons", "tor", "fre", "lör", "sön"][o.days.findIndex((x) => x.date === d)] : String(Number(d.slice(8))));
  const nav = (p: typeof period) => `/admin/ekonomi?${periodQuery(p)}`;
  const toggle = (active: boolean) => (active ? "rounded-full bg-brand-700 px-3.5 py-1.5 text-sm font-medium text-white" : "rounded-full border border-line bg-white px-3.5 py-1.5 text-sm font-medium text-ink-muted hover:bg-brand-50");

  return (
    <>
      <PageHeader
        title="Ekonomi"
        description={`Omsättning från dagsavsluten och lönekostnad från arbetstiden · ${period.label}`}
        actions={
          <>
            <Link href={nav(previousPeriod(period))} className={buttonVariants({ variant: "secondary" })}>‹ Föregående</Link>
            {period.to < today ? <Link href={nav(nextPeriod(period))} className={buttonVariants({ variant: "secondary" })}>Nästa ›</Link> : null}
            <PrintButton />
          </>
        }
      />

      <div className="mb-6 flex flex-wrap gap-2 print:hidden" role="navigation" aria-label="Period">
        <Link href={nav(weekPeriod(period.kind === "week" ? period.from : today))} aria-current={isWeek ? "page" : undefined} className={toggle(isWeek)}>Vecka</Link>
        <Link href={nav(monthPeriod({ year: Number(period.to.slice(0, 4)), month: Number(period.to.slice(5, 7)) }))} aria-current={period.kind === "month" ? "page" : undefined} className={toggle(period.kind === "month")}>Månad</Link>
      </div>

      <section aria-label="Nyckeltal" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rise-in"><StatCard label="Omsättning" value={kr(o.current.revenueOre)} icon={Wallet} hint={`${change((t) => t.revenueOre)} · ${o.current.closingDays} dagar med dagsavslut`} /></div>
        <div className="rise-in [animation-delay:60ms]">{o.current.plannedLaborOre > 0 ? (
          <StatCard
            label="Lönekostnad, prognos (timlön)"
            value={kr(totalLabor)}
            icon={CircleDollarSign}
            hint={`${kr(o.current.laborOre)} registrerat + ${kr(o.current.plannedLaborOre)} planerat enligt schemat · ${change((t) => t.laborOre + t.plannedLaborOre)} · med semesterersättning ${kr(withHolidayPay(totalLabor))}, före skatt och arbetsgivaravgifter`}
          />
        ) : (
          <StatCard label="Lönekostnad (timlön)" value={kr(o.current.laborOre)} icon={CircleDollarSign} hint={`${change((t) => t.laborOre)} · med semesterersättning ${kr(withHolidayPay(o.current.laborOre))}, före skatt och arbetsgivaravgifter`} />
        )}</div>
        <div className="rise-in [animation-delay:120ms]"><StatCard label="Lön av omsättningen" value={share === null ? "–" : `${String(share).replace(".", ",")} %`} icon={Percent} hint={share === null ? "Kräver dagsavslut" : "Lönekostnad (inkl. prognos) delat med omsättning, dagar med dagsavslut"} /></div>
        <div className="rise-in [animation-delay:180ms]"><StatCard label="Saknade dagsavslut" value={o.current.missingClosings} icon={AlertTriangle} hint="Dagar med golfshoppass men utan avslut" /></div>
      </section>

      <Card className="mt-6">
        <CardHeader><CardTitle>Rapport för {period.label.toLowerCase()}</CardTitle><CardDescription>Fasta regler, ingen AI: samma siffror ger alltid samma text. {o.comparison ? (o.comparison.partial ? `Perioden pågår: jämfört med ${o.comparison.label}.` : `Jämfört med ${o.previous.label.toLowerCase()}.`) : "Perioden har just börjat: ingen jämförelse än."}</CardDescription></CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-2">
            {o.observations.map((ob, i) => {
              const Icon = ob.tone === "good" ? CheckCircle2 : ob.tone === "warning" ? AlertTriangle : Info;
              return (
                <li key={i} className="rise-in flex gap-2.5 text-sm" style={{ animationDelay: `${i * 50}ms` }}>
                  <Icon className={`mt-0.5 size-4 shrink-0 ${ob.tone === "good" ? "text-emerald-700" : ob.tone === "warning" ? "text-warning-700" : "text-ink-muted"}`} aria-hidden />
                  <span><span className="sr-only">{ob.tone === "good" ? "Bra: " : ob.tone === "warning" ? "Observera: " : ""}</span>{ob.text}</span>
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Omsättning per dag</CardTitle><CardDescription>Dagens summa ur dagsavslutet. Streckad linje = avslut saknas för en dag med pass.</CardDescription></CardHeader>
          <CardContent>
            <BarChart
              title="Omsättning per dag"
              data={o.days.map((d) => ({ key: d.date, label: dayLabel(d.date), value: d.revenueOre, detail: d.missingClosing ? "avslut saknas" : d.date > today ? "inte ännu" : undefined, missing: d.missingClosing }))}
              formatValue={formatSek}
              formatAxis={shortKr}
              labelEvery={isWeek ? 1 : 5}
              emptyText="Inga dagsavslut för perioden."
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Lönekostnad per dag</CardTitle><CardDescription>Godkänd och ännu inte godkänd tid × timlön, före skatt. Pass som inte registrerats än räknas enligt schemat (prognos).</CardDescription></CardHeader>
          <CardContent>
            <BarChart
              title="Lönekostnad per dag"
              data={o.days.map((d) => ({ key: d.date, label: dayLabel(d.date), value: d.approvedLaborOre + d.preliminaryLaborOre + (d.plannedLaborOre ?? 0), detail: [d.preliminaryLaborOre > 0 ? `${formatSek(d.preliminaryLaborOre)} ej godkänt` : "", d.plannedLaborOre ? `${formatSek(d.plannedLaborOre)} planerat enligt schemat (prognos)` : ""].filter(Boolean).join(" · ") || undefined }))}
              formatValue={formatSek}
              formatAxis={shortKr}
              labelEvery={isWeek ? 1 : 5}
              emptyText="Ingen arbetad tid med timlön för perioden."
            />
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Omsättning, tolv månader</CardTitle></CardHeader>
          <CardContent>
            <BarChart title="Omsättning per månad" data={o.trend.map((t) => ({ key: t.key, label: t.label, value: t.revenueOre }))} formatValue={formatSek} formatAxis={shortKr} labelEvery={2} emptyText="Inga dagsavslut de senaste tolv månaderna." />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Lönekostnad, tolv månader</CardTitle><CardDescription>Registrerad tid, och prognos enligt schemat för pass som inte registrerats än.</CardDescription></CardHeader>
          <CardContent>
            <BarChart title="Lönekostnad per månad" data={o.trend.map((t) => ({ key: t.key, label: t.label, value: t.laborOre + t.plannedLaborOre, detail: t.plannedLaborOre > 0 ? `varav ${formatSek(t.plannedLaborOre)} planerat (prognos)` : undefined }))} formatValue={formatSek} formatAxis={shortKr} labelEvery={2} emptyText="Ingen lönekostnad de senaste tolv månaderna." />
          </CardContent>
        </Card>
      </div>

      <Notice tone="info" title="Vad siffrorna bygger på" className="mt-6">
        Omsättningen är dagens summa i dagsavsluten (det senast inskickade per dag). Lönekostnaden är timlön för arbetad tid. Golfshopens pass som inte registrerats än räknas enligt schemat och märks som prognos. Fast månadslön,
        arbetsgivaravgifter och andra kostnader ingår inte. Vinst mot inköpspris kommer när inköpspriserna finns i systemet.
      </Notice>
    </>
  );
}
