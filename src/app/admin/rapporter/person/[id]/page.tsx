import { ArrowLeft, Download } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MonthNav } from "@/components/layout/month-nav";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { PrintButton } from "@/components/ui/print-button";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { monthParam, parseMonthParam } from "@/domain/calendar";
import { formatDuration, formatSek } from "@/domain/money";
import { reviewHref } from "@/domain/review-back";
import { CATEGORY_LABEL } from "@/domain/roles";
import { formatDateLong, formatDateShort, formatMonthYear, formatTime, localToInstant } from "@/domain/time";
import { statusLabel } from "@/modules/bollplockare/server/reports";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { getPersonReport } from "@/server/services/monthly-report";

export const metadata: Metadata = { title: "Månadsrapport" };

/** Individuell månadsrapport: allt en persons arbete i en månad, att granska, skriva ut som PDF eller ladda ner till Excel. */
export default async function PersonReportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ m?: string }> }) {
  const session = await requireAdminArea();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const now = new Date();
  const ym = parseMonthParam(sp.m, now);
  let r;
  try {
    r = await getPersonReport(getDb(), toActor(session), { employeeId: id, ...ym });
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const t = r.totals;
  const waiting = r.rows.filter((x) => x.approvedMinutes === null).length;
  const month = monthParam(ym);
  const rate = t.ratesOre.length === 0 ? "–" : t.ratesOre.map((o) => `${formatSek(o)}/h`).join(" och ");

  return (
    <>
      <Link href={`/admin/rapporter?m=${month}`} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink print:hidden"><ArrowLeft className="size-4" aria-hidden /> Godkänn tid och lön</Link>
      <PageHeader
        title={`Månadsrapport · ${r.employee.name}`}
        description={`${CATEGORY_LABEL[r.employee.category]} · ${formatMonthYear(ym.year, ym.month)}`}
        actions={
          <>
            <span className="print:hidden"><MonthNav basePath={`/admin/rapporter/person/${id}`} ym={ym} now={now} /></span>
            <a href={`/admin/rapporter/export?m=${month}&anstalld=${id}&format=xlsx`} className={`${buttonVariants({ variant: "secondary" })} print:hidden`}><Download className="size-4" aria-hidden /> Excel</a>
            <PrintButton>Skriv ut / spara som PDF</PrintButton>
          </>
        }
      />
      <div className="mb-6 flex flex-wrap items-center gap-2">
        {r.locked ? <Badge tone="success">Månaden är låst</Badge> : <Badge tone="neutral">Månaden är öppen</Badge>}
        {waiting > 0 ? <Badge tone="warning">{waiting} {waiting === 1 ? "pass" : "pass"} väntar på godkännande</Badge> : r.rows.length > 0 ? <Badge tone="success">Allt är godkänt</Badge> : null}
        {!r.employee.hourlyPaid ? <Badge tone="neutral">{r.employee.fixedSalary ? "Fast lön" : "Ingår inte i timlön"}</Badge> : null}
      </div>

      <section aria-label="Sammanfattning" className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Antal pass" value={t.sessions} hint={t.correctedSessions > 0 ? `${t.correctedSessions} korrigerade av Admin` : "Inga korrigeringar"} />
        <StatCard label="Godkänd tid" value={formatDuration(t.approvedMinutes)} hint={t.pendingMinutes > 0 ? `${formatDuration(t.pendingMinutes)} väntar på godkännande` : `Registrerad: ${formatDuration(t.registeredMinutes)}`} />
        <StatCard label="Timlön" value={rate} hint={t.overtimeMinutes > 0 ? `Varav extra tid: ${formatDuration(t.overtimeMinutes)}` : "Ingen extra tid"} />
        <StatCard label="Ersättning före skatt" value={formatSek(t.totalOre)} hint={t.adjustmentOre !== 0 ? `Inklusive justering ${formatSek(t.adjustmentOre)}` : "Godkänd tid × timlön"} />
      </section>

      <Card>
        <CardContent className="p-0">
          {r.rows.length === 0 ? (
            <EmptyState title="Inga pass den här månaden" />
          ) : (
            <TableWrap className="rounded-none border-0 shadow-none">
              <Table>
                <thead><tr><Th>Datum</Th><Th>Från–till</Th><Th align="right">Rast</Th><Th align="right">Extra tid</Th><Th align="right">Registrerad</Th><Th align="right">Godkänd</Th><Th align="right">Ersättning</Th><Th>Status</Th><Th className="print:hidden" /></tr></thead>
                <tbody>
                  {r.rows.map((x) => (
                    <tr key={x.entryId}>
                      <Td className="first-letter:uppercase">{formatDateLong(localToInstant(x.workDate, "12:00"))}</Td>
                      <Td className="tabular-nums">{x.startedAt ? formatTime(x.startedAt) : "–"}–{x.endedAt ? formatTime(x.endedAt) : "pågår"}</Td>
                      <Td align="right">{x.pausedMinutes ? `${x.pausedMinutes} min` : "–"}</Td>
                      <Td align="right">{x.overtimeMinutes ? `${x.overtimeMinutes} min` : "–"}</Td>
                      <Td align="right">{formatDuration(x.registeredMinutes)}</Td>
                      <Td align="right">{x.approvedMinutes === null ? "–" : formatDuration(x.approvedMinutes)}</Td>
                      <Td align="right">{x.compensationOre === null ? "–" : formatSek(x.compensationOre)}</Td>
                      <Td>{statusLabel(x.status)}{x.corrected ? " · korrigerad" : ""}{x.needsReview ? " · behöver kontrolleras" : ""}</Td>
                      <Td className="print:hidden"><Link href={reviewHref(x.entryId, `/admin/rapporter/person/${id}?m=${monthParam(ym)}`)} className="text-brand-700 hover:underline">Granska</Link></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </TableWrap>
          )}
        </CardContent>
      </Card>

      {r.adjustments.length > 0 ? (
        <Card className="mt-6">
          <CardContent className="p-0">
            <h2 className="border-b border-line px-4 py-3 text-base font-semibold">Justeringar efter att månaden låsts</h2>
            <ul className="divide-y divide-line text-sm">
              {r.adjustments.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                  <span className="tabular-nums">{formatDateShort(localToInstant(a.date, "12:00"))}</span>
                  <b>{a.minutesDelta > 0 ? "+" : "−"}{Math.abs(a.minutesDelta)} min</b>
                  <span>{formatSek(a.amountDeltaOre)}</span>
                  <span className="text-ink-muted">{a.reason} (av {a.createdBy})</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <p className="mt-4 text-xs text-ink-muted">Det här är löneunderlag. Systemet betalar ingenting och drar ingen skatt. En ändrad timlön påverkar aldrig tid som redan är godkänd. Rapporten visar bara det som gäller {r.employee.name}.</p>
    </>
  );
}
