import { pillClass } from "@/components/ui/pill";
import { formatDayLong } from "@/domain/date-format";
import { CalendarX, CheckCircle2, Folder, Wallet } from "lucide-react";
import type { Metadata } from "next";
import { MonthNav } from "@/components/layout/month-nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { monthParam, parseMonthParam } from "@/domain/calendar";
import Link from "next/link";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatSek } from "@/domain/money";
import { oreToKronorInput } from "./kronor";
import { formatDateLong, formatDateShort, formatMonthYear, formatTime, localToInstant } from "@/domain/time";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { getClosingsArchive, getClosingsMonth } from "@/server/services/daily-closing";
import { periodQuery, quickPeriods } from "@/domain/report-period";
import { correctClosingAction, markReviewedAction } from "./actions";

export const metadata: Metadata = { title: "Dagsavslut" };

export default async function AdminClosingsPage({ searchParams }: { searchParams: Promise<{ m?: string; datum?: string; anstalld?: string; fel?: string; rattat?: string }> }) {
  const session = await requireAdminArea();
  const sp = await searchParams;
  const now = new Date();
  // Kommer man från en notis (?datum=…) visas den dagens månad.
  const focus = sp.datum && /^\d{4}-\d{2}-\d{2}$/.test(sp.datum) ? sp.datum : undefined;
  const ym = parseMonthParam(sp.m ?? focus?.slice(0, 7), now);
  const archive = await getClosingsArchive(getDb(), toActor(session));
  // Personfiltret får bara vara en av dem som verkligen skickat in något.
  const person = archive.people.find((p) => p.id === sp.anstalld);
  const month = await getClosingsMonth(getDb(), toActor(session), { ...ym, now, employeeId: person?.id });
  const latest = month.days[0];

  return (
    <>
      <PageHeader
        title="Dagsavslut"
        description={`Bilder och dagens summa som personalen skickat in · ${formatMonthYear(ym.year, ym.month)}`}
        actions={<MonthNav basePath="/admin/dagsavslut" params={{ anstalld: person?.id }} ym={ym} now={now} />}
      />

      {sp.fel ? <Notice tone="danger" className="mb-4">{sp.fel.slice(0, 300)}</Notice> : null}
      {sp.rattat ? <Notice tone="success" className="mb-4">Rättelsen är sparad. Den ersätter det förra avslutet, som finns kvar. Den som skickade in har fått en notis.</Notice> : null}

      <Card className="mb-6 p-4">
        <h2 className="text-sm font-semibold">Underlag till redovisningen</h2>
        <p className="mt-0.5 text-xs text-ink-muted">Ett paket per vecka eller månad: PDF med sammanställning och alla bilder, och Excel med summa per dag. Ladda ner och skicka till redovisningsfirman. Saknade och suddiga avslut är märkta.</p>
        <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {quickPeriods(now).map(({ label, period }) => (
            <li key={label} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-sm">
              <span><span className="font-medium">{label}</span><span className="block text-xs text-ink-muted">{period.label}</span></span>
              <span className="flex gap-2">
                <a href={`/admin/dagsavslut/export?${periodQuery(period)}&format=pdf`} className="font-medium text-brand-700 hover:underline">PDF</a>
                <a href={`/admin/dagsavslut/export?${periodQuery(period)}&format=xlsx`} className="font-medium text-brand-700 hover:underline">Excel</a>
              </span>
            </li>
          ))}
        </ul>
      </Card>

      <div className="mb-6 flex flex-col gap-4 rounded-card border border-line bg-white p-4 shadow-card">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="m" value={monthParam(ym)} />
          <div className="w-full sm:w-56">
            <Label htmlFor="ds-person">Person</Label>
            <select id="ds-person" name="anstalld" defaultValue={person?.id ?? ""} className="h-11 w-full rounded-lg border border-field bg-white px-3 text-base sm:h-10 sm:text-sm">
              <option value="">Alla</option>
              {archive.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div className="w-full sm:w-48">
            <Label htmlFor="ds-datum">Gå till datum</Label>
            <Input id="ds-datum" name="datum" type="date" defaultValue={focus ?? ""} />
          </div>
          <Button type="submit" variant="secondary">Visa</Button>
          {person || focus ? <Link href={`/admin/dagsavslut?m=${monthParam(ym)}`} className="pb-2 text-sm text-ink-muted underline">Rensa</Link> : null}
        </form>
        {archive.years.length > 0 ? (
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">Arkiv: alla år och månader</summary>
            <ul className="mt-3 flex flex-col gap-3">
              {archive.years.map((y) => (
                <li key={y.year}>
                  <p className="mb-1 font-semibold"><Folder className="mr-1 inline size-4 text-brand-700" aria-hidden />{y.year}</p>
                  <ul className="flex flex-wrap gap-2 pl-5">
                    {y.months.map((m) => {
                      const key = `${y.year}-${String(m.month).padStart(2, "0")}`;
                      const active = key === monthParam(ym);
                      return (
                        <li key={key}>
                          <Link href={`/admin/dagsavslut?m=${key}${person ? `&anstalld=${person.id}` : ""}`} aria-current={active ? "page" : undefined} className={pillClass(active)}>
                            <span className="first-letter:uppercase">{formatMonthYear(y.year, m.month).split(" ")[0]}</span> ({m.count}{m.newCount > 0 ? `, ${m.newCount} ogranskade` : ""})
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>

      <section aria-label="Sammanfattning" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Senaste dagens summa"
          value={latest ? formatSek(latest.dayTotalOre) : "–"}
          icon={Wallet}
          hint={latest ? `${formatDateLong(localToInstant(latest.date, "12:00"))}${latest.closings.length > 1 ? ` · ${latest.closings.length} inskickade` : ""}` : "Inget inskickat i månaden"}
        />
        <StatCard label="Månadens summa" value={formatSek(month.monthTotalOre)} icon={Wallet} hint={`${month.days.length} dagar med avslut`} />
        <StatCard label="Ej granskade" value={month.newCount} icon={CheckCircle2} hint="Markera som granskade när du tittat" />
        <StatCard label="Dagar utan avslut" value={month.missingDates.length} icon={CalendarX} hint="Passerade dagar med pass i golfshopen" />
      </section>

      {month.missingDates.length > 0 ? (
        <Notice tone="warning" title="Dagsavslut saknas" className="mt-6">
          Inget dagsavslut har skickats in för: {month.missingDates.slice(-10).map((d) => formatDateShort(localToInstant(d, "12:00"))).join(", ")}
          {month.missingDates.length > 10 ? ` (och ${month.missingDates.length - 10} tidigare dagar)` : ""}.
        </Notice>
      ) : null}

      <div className="mt-6 flex flex-col gap-5">
        {month.days.length === 0 ? (
          <Card><EmptyState icon={Folder} title={person ? `Inga dagsavslut från ${person.name} den här månaden` : "Inga dagsavslut den här månaden"}>När personalen skickar in ett avslut hamnar det här, en mapp per dag.</EmptyState></Card>
        ) : (
          month.days.map((day) => (
            <Card key={day.date} className={`overflow-hidden ${focus === day.date ? "border-brand-400 ring-2 ring-brand-200" : ""}`}>
              <h2 className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-stone-50/70 px-5 py-3 text-sm font-semibold">
                <Folder className="size-4 text-brand-700" aria-hidden />
                <span className="first-letter:uppercase">{formatDayLong(day.date)}</span>
                <span className="ml-auto tabular-nums">Dagens summa: {formatSek(day.dayTotalOre)}</span>
              </h2>
              <ul className="divide-y divide-line">
                {day.closings.map((c, i) => (
                  <li key={c.id} className="flex flex-col gap-3 p-4 sm:flex-row">
                    <a href={`/api/dagsavslut/${c.id}/bild`} target="_blank" rel="noopener noreferrer" className="shrink-0" aria-label="Öppna bilden i full storlek">
                      {/* eslint-disable-next-line @next/next/no-img-element -- skyddad bild från vår egen inloggade route */}
                      <img src={`/api/dagsavslut/${c.id}/bild`} alt={`Dagsavslut ${formatDayLong(day.date)} från ${c.employeeName}`} loading="lazy" className="h-40 w-full rounded-lg border border-line bg-stone-100 object-cover sm:w-56" />
                    </a>
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="font-semibold">{c.employeeName}</p>
                      <p className="text-ink-muted">Inskickat {formatDateShort(c.uploadedAt)} kl. {formatTime(c.uploadedAt)}</p>
                      <p className="mt-1 tabular-nums">Summa: <b>{formatSek(c.dayTotalOre)}</b>{i > 0 ? <span className="ml-2 text-ink-muted">(tidigare inskickat)</span> : null}</p>
                      {c.shopSalesOre !== null || c.vatOre !== null ? (
                        <p className="tabular-nums text-ink-muted">
                          {c.shopSalesOre !== null && c.rangeSalesOre !== null ? `Golfshopen ${formatSek(c.shopSalesOre)} · Rangen ${formatSek(c.rangeSalesOre)}` : ""}
                          {c.shopSalesOre !== null && c.vatOre !== null ? " · " : ""}
                          {c.vatOre !== null ? `Moms ${formatSek(c.vatOre)}` : ""}
                        </p>
                      ) : null}
                      {c.corrected ? <p className="mt-1"><Badge tone="info">Rättat av Admin</Badge></p> : null}
                      {c.note ? <p className="mt-1 italic text-ink-muted">”{c.note}”</p> : null}
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {c.blurry ? <Badge tone="warning">Kan vara suddig: kontrollera siffrorna</Badge> : null}
                        {c.status === "REVIEWED" ? (
                          <Badge tone="success">Granskat av {c.reviewedByName}{c.reviewedAt ? ` ${formatDateShort(c.reviewedAt)}` : ""}</Badge>
                        ) : (
                          <form action={markReviewedAction}>
                            <input type="hidden" name="id" value={c.id} />
                            <Button type="submit" size="sm" variant="secondary">Markera som granskat</Button>
                          </form>
                        )}
                        <a href={`/api/dagsavslut/${c.id}/bild`} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-brand-700 hover:underline">Öppna bild</a>
                        <a href={`/api/dagsavslut/${c.id}/bild?ladda=1`} className="text-sm font-medium text-brand-700 hover:underline">Ladda ner</a>
                        <a href={`/api/dagsavslut/${c.id}/pdf`} className="text-sm font-medium text-brand-700 hover:underline">PDF</a>
                      </div>
                      {i === 0 ? (
                        <details className="mt-3 rounded-lg border border-line p-3">
                          <summary className="cursor-pointer text-sm font-medium text-brand-700">Rätta summorna</summary>
                          <form action={correctClosingAction} className="mt-3 grid gap-3 sm:grid-cols-2">
                            <input type="hidden" name="id" value={c.id} />
                            <input type="hidden" name="date" value={day.date} />
                            <p className="text-xs text-ink-muted sm:col-span-2">Rättelsen ersätter dagens summa. Det du rättar finns kvar i listan, med bilden. Den som skickade in får veta.</p>
                            <Label className="flex flex-col gap-1">Dagens summa (kr)<Input name="total" required inputMode="decimal" defaultValue={oreToKronorInput(c.dayTotalOre)} /></Label>
                            <Label className="flex flex-col gap-1">Moms (kr)<Input name="vat" inputMode="decimal" defaultValue={oreToKronorInput(c.vatOre)} /></Label>
                            <Label className="flex flex-col gap-1">Golfshopen (kr)<Input name="shop" inputMode="decimal" defaultValue={oreToKronorInput(c.shopSalesOre)} /></Label>
                            <Label className="flex flex-col gap-1">Rangen (kr)<Input name="range" inputMode="decimal" defaultValue={oreToKronorInput(c.rangeSalesOre)} /></Label>
                            <Label className="flex flex-col gap-1 sm:col-span-2">Varför rättar du? (krävs)<Input name="reason" required maxLength={400} /></Label>
                            <div className="sm:col-span-2"><Button type="submit" size="sm">Spara rättelse</Button></div>
                          </form>
                        </details>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          ))
        )}
      </div>

      <p className="mt-6 text-xs text-ink-muted">Dagens summa är den senast inskickade för dagen. Bilderna ligger i skyddad lagring och visas bara för administratörer. Månad: {monthParam(ym)}.</p>
    </>
  );
}
