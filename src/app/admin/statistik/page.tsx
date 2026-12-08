import { AlertTriangle, ArrowDownRight, ArrowUpRight, CircleDollarSign, Minus, Percent, TrendingUp, Wallet } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { StockChart, type StockPoint } from "@/components/charts/stock-chart";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatSek } from "@/domain/money";
import { type Profit, STATS_PERIOD_KINDS, STATS_PERIOD_LABEL, type Summary, marginPct, pctChange } from "@/domain/statistics";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { type StatisticsView, getStatistics } from "@/server/services/statistics";
import { cn } from "@/lib/utils";
import { CostForm, SeasonForm } from "./cost-forms";
import { voidCostAction } from "./actions";

export const metadata: Metadata = { title: "Statistik" };

const kr = (ore: number) => `${Math.round(ore / 100).toLocaleString("sv-SE")} kr`;
const MONTH_NAMES = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"];
const monthLabel = (ym: string) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const dateFmt = (d: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("sv-SE", { timeZone: "UTC", ...opts }).format(new Date(`${d}T12:00:00Z`)).replace(/\./g, "");
const pointTitle = (from: string, to: string) =>
  from === to ? dateFmt(from, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : `${dateFmt(from, { day: "numeric", month: "short" })} – ${dateFmt(to, { day: "numeric", month: "short", year: "numeric" })}`;

/** Grön eller röd förändring. `inverse`: ökning är dåligt (kostnader). Null = inget att jämföra med. */
function Delta({ pct, inverse = false, unit = "%", label }: { pct: number | null; inverse?: boolean; unit?: string; label?: string }) {
  if (pct === null) return <span className="inline-flex items-center gap-1 text-xs text-ink-muted"><Minus className="size-3.5" aria-hidden />{label ?? "Inget att jämföra med"}</span>;
  const up = pct > 0;
  const good = pct === 0 ? null : inverse ? !up : up;
  const Icon = pct === 0 ? Minus : up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums", good === null ? "bg-slate-100 text-slate-600" : good ? "bg-brand-100 text-brand-800" : "bg-danger-50 text-danger-700")}>
      <Icon className="size-3.5" aria-hidden />
      {pct > 0 ? "+" : pct < 0 ? "−" : ""}
      {Math.abs(pct)} {unit}
      <span className="sr-only">{good === null ? "" : good ? ", bättre" : ", sämre"}</span>
    </span>
  );
}

function Kpi({ label, value, icon: Icon, delta, hint, unknown }: { label: string; value: string; icon: typeof Wallet; delta?: React.ReactNode; hint?: string; unknown?: boolean }) {
  return (
    <Card className="rise-in p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm text-ink-muted">{label}</p>
        <span className="flex size-9 items-center justify-center rounded-lg bg-brand-50 text-brand-700"><Icon className="size-[18px]" aria-hidden /></span>
      </div>
      <p className={cn("mt-2 font-semibold tracking-tight tabular-nums", unknown ? "text-base text-warning-700 sm:text-xl" : "text-2xl text-ink sm:text-3xl")}>{value}</p>
      <div className="mt-2 flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1">{delta}</div>
      {hint ? <p className="mt-1.5 text-xs text-ink-muted">{hint}</p> : null}
    </Card>
  );
}

const profitText = (p: Profit) => (p.state === "ok" ? kr(p.ore) : "Kan inte beräknas");
const rev = (s: Summary, basis: StatisticsView["basis"]) => (basis === "NET" ? (s.netOre ?? 0) : s.grossOre);

export default async function StatisticsPage({ searchParams }: { searchParams: Promise<{ p?: string; fran?: string; till?: string }> }) {
  const session = await requireAdminArea();
  const sp = await searchParams;
  const v = await getStatistics(getDb(), toActor(session), sp, new Date());
  const { current: c, previous: pv, basis } = v;
  const net = basis === "NET";
  const vatLabel = net ? "utan moms" : "inklusive moms";

  // ---- nyckeltal ----
  const curRev = rev(c, basis);
  const prevRev = pv ? rev(pv, basis) : null;
  const avg = c.closingDays > 0 ? Math.round(curRev / c.closingDays) : null;
  const prevAvg = pv && pv.closingDays > 0 ? Math.round(rev(pv, basis) / pv.closingDays) : null;
  const costsKnown = c.monthsMissingCosts.length === 0;
  const totalCost = c.laborOre + c.costOre;
  const prevCostKnown = !!pv && pv.monthsMissingCosts.length === 0;
  const profitOk = c.profit.state === "ok";
  const prevProfitOk = !!pv && pv.profit.state === "ok";
  const margin = profitOk && net && c.netOre ? marginPct((c.profit as { ore: number }).ore, c.netOre) : null;
  const prevMargin = prevProfitOk && pv?.netOre ? marginPct((pv.profit as { ore: number }).ore, pv.netOre) : null;
  const cmpLabel = v.comparison ? v.comparison.label.toLowerCase() : null;

  // ---- diagramdata ----
  const toPoints = (): StockPoint[] =>
    v.series.map((s) => ({
      key: s.date,
      label: s.label,
      title: pointTitle(s.date, s.to),
      missing: s.missing,
      values: { total: s.total, shop: s.shop, range: s.range, profit: s.profit, profitShop: s.profitShop, profitRange: s.profitRange },
    }));
  const points = toPoints();
  const reasons = (p: Profit) => (p.state === "unknown" ? p.reasons.join(". ") + "." : undefined);
  const noSplit = !c.splitComplete ? `${c.closingDays > 0 ? "Några" : "Alla"} dagsavslut saknar uppdelning mellan golfshop och range, så de räknas inte per verksamhetsdel.` : undefined;
  const shopShare = c.shopGrossOre + c.rangeGrossOre > 0 ? Math.round((c.shopGrossOre / (c.shopGrossOre + c.rangeGrossOre)) * 100) : null;

  const periodHref = (k: string) => `/admin/statistik?p=${k}`;
  const today = v.today;
  const months = [...new Set([...v.dayRows.map((d) => d.date.slice(0, 7)), today.slice(0, 7)])].sort().reverse().map((m) => ({ value: m, label: monthLabel(m) }));
  const missingList = c.missingDays;

  return (
    <>
      <AutoRefresh seconds={30} />
      <PageHeader title="Statistik" description={`Ekonomisk överblick från dagsavsluten · ${v.range.label}`} />

      {/* Tidsfilter */}
      <nav className="mb-6 flex flex-wrap items-center gap-2 print:hidden" aria-label="Period">
        {STATS_PERIOD_KINDS.map((k) => {
          const active = v.range.kind === k;
          return (
            <Link key={k} href={periodHref(k)} aria-current={active ? "page" : undefined} className={cn("rounded-full px-4 py-2 text-sm font-medium transition-colors", active ? "bg-brand-700 text-white shadow-card" : "border border-line bg-white text-ink-muted hover:bg-brand-50")}>
              {STATS_PERIOD_LABEL[k]}
            </Link>
          );
        })}
      </nav>
      {v.range.kind === "eget" ? (
        <form method="get" className="mb-6 flex flex-wrap items-end gap-3 print:hidden">
          <input type="hidden" name="p" value="eget" />
          <div><Label htmlFor="fran">Från</Label><Input id="fran" name="fran" type="date" defaultValue={v.range.from} max={today} required /></div>
          <div><Label htmlFor="till">Till</Label><Input id="till" name="till" type="date" defaultValue={v.range.to} required /></div>
          <SubmitButton pendingText="Visar…">Visa</SubmitButton>
          <p className="text-xs text-ink-muted">Högst 366 dagar.</p>
        </form>
      ) : null}

      {/* Det som saknas */}
      {v.elapsedTo === null ? (
        <Notice tone="info" className="mb-6">Perioden har inte börjat än. Inga dagsavslut finns att visa.</Notice>
      ) : (
        <div className="mb-6 flex flex-col gap-3">
          {missingList.length > 0 ? (
            <Notice tone="warning" title={`${missingList.length} ${missingList.length === 1 ? "dagsavslut saknas" : "dagsavslut saknas"}`}>
              Dagar med golfshoppass men utan dagsavslut: {missingList.slice(0, 8).map((d) => dateFmt(d, { day: "numeric", month: "short" })).join(", ")}
              {missingList.length > 8 ? ` och ${missingList.length - 8} till` : ""}. Siffrorna är ofullständiga tills de är inskickade.{" "}
              <Link href="/admin/dagsavslut" className="font-medium underline underline-offset-2">Till Dagsavslut</Link>
            </Notice>
          ) : null}
          {c.closingDays > 0 && !c.vatComplete ? <Notice tone="warning">Moms saknas på några dagsavslut. Omsättningen visas därför inklusive moms och vinsten kan inte beräknas exakt.</Notice> : null}
          {noSplit ? <Notice tone="info">{noSplit}</Notice> : null}
        </div>
      )}

      {/* Nyckeltal */}
      <section aria-label="Nyckeltal" className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-5">
        <Kpi
          label="Total omsättning"
          icon={Wallet}
          value={kr(curRev)}
          delta={<Delta pct={prevRev === null ? null : pctChange(curRev, prevRev)} />}
          hint={cmpLabel ? `${vatLabel} · mot ${cmpLabel}` : vatLabel}
        />
        <Kpi
          label="Total vinst"
          icon={TrendingUp}
          value={profitText(c.profit)}
          unknown={!profitOk}
          delta={profitOk ? <Delta pct={prevProfitOk && c.profit.state === "ok" && pv?.profit.state === "ok" ? pctChange(c.profit.ore, pv.profit.ore) : null} /> : null}
          hint={profitOk ? `Omsättning utan moms minus kostnader · mot ${cmpLabel ?? "perioden före"}` : reasons(c.profit)}
        />
        <Kpi
          label="Totala kostnader"
          icon={CircleDollarSign}
          value={costsKnown ? kr(totalCost) : "Kan inte beräknas"}
          unknown={!costsKnown}
          delta={costsKnown && prevCostKnown && pv ? <Delta pct={pctChange(totalCost, pv.laborOre + pv.costOre)} inverse /> : null}
          hint={costsKnown ? `Lön ${kr(c.laborOre)} + övriga ${kr(c.costOre)}` : `Lön ${kr(c.laborOre)}. Kostnader saknas för ${[...new Set(c.monthsMissingCosts.map((m) => monthLabel(m.month)))].join(", ")}.`}
        />
        <Kpi
          label="Vinstmarginal"
          icon={Percent}
          value={margin === null ? (profitOk ? "–" : "Kan inte beräknas") : `${String(margin).replace(".", ",")} %`}
          unknown={!profitOk}
          delta={margin !== null && prevMargin !== null ? <Delta pct={Math.round(margin - prevMargin)} unit="pp" /> : null}
          hint={margin !== null && prevMargin !== null ? "Förändring i procentenheter" : "Vinst delat med omsättning utan moms"}
        />
        <Kpi
          label="Snitt omsättning per dag"
          icon={Wallet}
          value={avg === null ? "–" : kr(avg)}
          delta={<Delta pct={avg !== null && prevAvg !== null ? pctChange(avg, prevAvg) : null} />}
          hint={`${c.closingDays} ${c.closingDays === 1 ? "dag" : "dagar"} med dagsavslut · ${vatLabel}`}
        />
      </section>

      {/* Tre diagram */}
      <div className="mt-6 grid gap-6">
        <Card className="rise-in">
          <CardHeader>
            <CardTitle>Golfshoppen</CardTitle>
            <CardDescription>Omsättning och vinst över perioden, {vatLabel}. Dra över kurvan för exakta belopp.</CardDescription>
          </CardHeader>
          <CardContent>
            <StockChart
              title="Golfshoppen"
              points={points}
              emptyText="Inga dagsavslut med uppdelning mellan golfshop och range i perioden."
              views={[
                { id: "rev", label: "Omsättning", lines: [{ key: "shop", label: "Golfshoppen" }] },
                { id: "profit", label: "Vinst", lines: [{ key: "profitShop", label: "Vinst golfshoppen" }], unavailable: reasons(c.shop.profit) },
              ]}
            />
          </CardContent>
        </Card>

        <Card className="rise-in">
          <CardHeader>
            <CardTitle>Rangen</CardTitle>
            <CardDescription>Omsättning och vinst över perioden, {vatLabel}.</CardDescription>
          </CardHeader>
          <CardContent>
            <StockChart
              title="Rangen"
              points={points}
              emptyText="Inga dagsavslut med uppdelning mellan golfshop och range i perioden."
              views={[
                { id: "rev", label: "Omsättning", lines: [{ key: "range", label: "Rangen" }] },
                { id: "profit", label: "Vinst", lines: [{ key: "profitRange", label: "Vinst rangen" }], unavailable: reasons(c.range.profit) },
              ]}
            />
          </CardContent>
        </Card>

        <Card className="rise-in">
          <CardHeader>
            <CardTitle>Hela verksamheten</CardTitle>
            <CardDescription>Golfshoppen och rangen tillsammans, {vatLabel}. Jämför verksamhetsdelarna och se hur omsättningen fördelas.</CardDescription>
          </CardHeader>
          <CardContent>
            <StockChart
              title="Hela verksamheten"
              points={points}
              views={[
                { id: "rev", label: "Omsättning", lines: [{ key: "total", label: "Totalt" }, { key: "shop", label: "Golfshoppen", tone: "second" }, { key: "range", label: "Rangen", tone: "third" }] },
                { id: "profit", label: "Vinst", lines: [{ key: "profit", label: "Total vinst" }], unavailable: reasons(c.profit) },
              ]}
            />
            <div className="mt-6 border-t border-line pt-5">
              <p className="text-sm font-medium text-ink">Andel av omsättningen</p>
              {shopShare === null ? (
                <p className="mt-2 text-sm text-ink-muted">Visas när dagsavsluten har uppdelning mellan golfshop och range.</p>
              ) : (
                <>
                  <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`Golfshoppen ${shopShare} procent, rangen ${100 - shopShare} procent`}>
                    <div className="bg-slate-500 transition-[width] duration-700" style={{ width: `${shopShare}%` }} />
                    <div className="bg-amber-500 transition-[width] duration-700" style={{ width: `${100 - shopShare}%` }} />
                  </div>
                  <dl className="mt-4 grid gap-4 sm:grid-cols-2">
                    {[
                      { name: "Golfshoppen", pct: shopShare, gross: c.shopGrossOre, dot: "bg-slate-500", profit: c.shop.profit, prev: pv?.shopGrossOre },
                      { name: "Rangen", pct: 100 - shopShare, gross: c.rangeGrossOre, dot: "bg-amber-500", profit: c.range.profit, prev: pv?.rangeGrossOre },
                    ].map((d) => (
                      <div key={d.name} className="rounded-xl border border-line p-4">
                        <dt className="flex items-center gap-2 text-sm text-ink-muted"><span className={cn("inline-block size-2.5 rounded-full", d.dot)} aria-hidden />{d.name}</dt>
                        <dd className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                          <span className="text-2xl font-semibold tabular-nums text-ink">{d.pct} %</span>
                          <span className="text-sm text-ink-muted tabular-nums">{kr(d.gross)} inkl. moms</span>
                          {d.prev !== undefined && d.prev !== null ? <Delta pct={pctChange(d.gross, d.prev)} /> : null}
                        </dd>
                        <dd className="mt-1 text-sm text-ink-muted">Vinst: <span className={cn("font-medium", d.profit.state === "ok" ? "text-ink" : "text-warning-700")}>{profitText(d.profit)}</span></dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-3 text-xs text-ink-muted">Moms på kvittot anges för hela dagen och fördelas på golfshop och range i proportion till försäljningen.</p>
                </>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Bäst och sämst */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        {[
          { title: "Bästa dagarna", rows: v.best, tone: "text-brand-700" },
          { title: "Svagaste dagarna", rows: v.worst, tone: "text-danger-700" },
        ].map((b) => (
          <Card key={b.title}>
            <CardHeader><CardTitle>{b.title}</CardTitle><CardDescription>Efter omsättning, {vatLabel}.</CardDescription></CardHeader>
            <CardContent>
              {b.rows.length === 0 ? (
                <p className="text-sm text-ink-muted">För få dagsavslut för att rangordna.</p>
              ) : (
                <ol className="divide-y divide-line">
                  {b.rows.map((r, i) => (
                    <li key={r.date} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                      <span className="flex items-center gap-3"><span className="w-5 text-ink-muted tabular-nums">{i + 1}</span><span className="capitalize">{r.weekday}</span><span className="text-ink-muted">{dateFmt(r.date, { day: "numeric", month: "short", year: "numeric" })}</span></span>
                      <span className={cn("font-semibold tabular-nums", b.tone)}>{kr(r.valueOre)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Historiska dagsavslut */}
      <Card className="mt-6">
        <CardHeader><CardTitle>Dagsavslut i perioden</CardTitle><CardDescription>Senast inskickade avslut per dag. Fler inskick samma dag betyder att avslutet korrigerats, och det senaste gäller.</CardDescription></CardHeader>
        <CardContent className="px-0 py-0">
          {v.dayRows.length === 0 ? (
            <p className="px-5 py-6 text-sm text-ink-muted">Inga dagar att visa.</p>
          ) : (
            <div className="max-h-[28rem] overflow-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead className="sticky top-0 bg-white text-left text-xs uppercase tracking-wide text-ink-muted">
                  <tr><th className="px-5 py-2.5 font-medium">Dag</th><th className="px-2 py-2.5 font-medium">Status</th><th className="px-2 py-2.5 text-right font-medium">Summa</th><th className="px-2 py-2.5 text-right font-medium">Golfshop</th><th className="px-2 py-2.5 text-right font-medium">Range</th><th className="px-2 py-2.5 text-right font-medium">Moms</th><th className="px-5 py-2.5 text-right font-medium">Avslut</th></tr>
                </thead>
                <tbody className="divide-y divide-line tabular-nums">
                  {v.dayRows.map((d) => (
                    <tr key={d.date} className={d.status === "MISSING" ? "bg-danger-50/60" : undefined}>
                      <td className="px-5 py-2.5"><span className="capitalize">{d.weekday}</span> {dateFmt(d.date, { day: "numeric", month: "short" })}</td>
                      <td className="px-2 py-2.5">{d.status === "OK" ? <Badge tone="success">Registrerat</Badge> : d.status === "MISSING" ? <Badge tone="danger">Saknas</Badge> : <span className="text-ink-muted">–</span>}</td>
                      <td className="px-2 py-2.5 text-right">{d.totalOre === null ? "–" : kr(d.totalOre)}</td>
                      <td className="px-2 py-2.5 text-right">{d.shopOre === null ? "–" : kr(d.shopOre)}</td>
                      <td className="px-2 py-2.5 text-right">{d.rangeOre === null ? "–" : kr(d.rangeOre)}</td>
                      <td className="px-2 py-2.5 text-right">{d.vatOre === null ? "–" : kr(d.vatOre)}</td>
                      <td className="px-5 py-2.5 text-right">{d.submissions === 0 ? "" : <Link href={`/admin/dagsavslut?datum=${d.date}`} className="text-brand-700 underline-offset-2 hover:underline">{d.submissions > 1 ? `${d.submissions} (korrigerat)` : "Visa"}</Link>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Kostnader */}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Kostnader</CardTitle>
          <CardDescription>Vinsten räknas på omsättning utan moms minus lönekostnaden (från arbetstiden) minus kostnaderna du registrerar här, per månad och verksamhet, utan moms. Skriv 0 om en månad saknar kostnader. Fast lön och arbetsgivaravgifter ingår inte i lönekostnaden: lägg in dem som övriga kostnader om de ska med.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <CostForm months={months} defaultMonth={today.slice(0, 7)} />
          {c.monthsMissingCosts.length > 0 ? (
            <Notice tone="warning" title="Kostnader saknas">
              <span className="flex items-start gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /><span>Vinsten visas inte förrän kostnader finns för: {c.monthsMissingCosts.map((m) => `${monthLabel(m.month)} (${m.category === "GOLFSHOP" ? "golfshoppen" : "rangen"})`).join(", ")}.</span></span>
            </Notice>
          ) : null}
          {v.costs.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[34rem] text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-ink-muted"><tr><th className="py-2 font-medium">Månad</th><th className="py-2 font-medium">Verksamhet</th><th className="py-2 font-medium">Typ</th><th className="py-2 text-right font-medium">Belopp</th><th className="py-2 pl-4 font-medium">Anteckning</th><th /></tr></thead>
                <tbody className="divide-y divide-line tabular-nums">
                  {v.costs.map((k) => (
                    <tr key={k.id}>
                      <td className="py-2 capitalize">{monthLabel(k.month)}</td>
                      <td className="py-2">{k.category === "GOLFSHOP" ? "Golfshoppen" : "Rangen"}</td>
                      <td className="py-2">{k.kind === "PURCHASES" ? "Varuinköp" : "Övrigt"}</td>
                      <td className="py-2 text-right">{formatSek(k.amountOre)}</td>
                      <td className="py-2 pl-4 text-ink-muted">{k.note ?? ""}</td>
                      <td className="py-2 text-right">
                        <form action={voidCostAction}><input type="hidden" name="id" value={k.id} /><button type="submit" className="text-sm text-danger-700 underline-offset-2 hover:underline">Stryk</button></form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader><CardTitle>Säsong</CardTitle><CardDescription>{v.seasonIsCustom ? "Säsongens datum är inställda av Admin." : "Förvald säsong: 1 april till 31 oktober. Ändra om golfcentret har en annan säsong."} Gäller varje år.</CardDescription></CardHeader>
        <CardContent><SeasonForm season={v.season} /></CardContent>
      </Card>

      <Notice tone="info" title="Vad siffrorna bygger på" className="mt-6">
        Allt räknas direkt ur de registrerade dagsavsluten (det senast inskickade per dag, som visar hela dagen hittills) och uppdateras automatiskt när ett avslut skickas in eller korrigeras.
        En pågående period jämförs med lika många dagar i perioden före. Lönekostnaden är timlön för arbetad tid. Inga siffror hittas på: saknas uppgifter visas det i stället för en gissning.
      </Notice>
    </>
  );
}
