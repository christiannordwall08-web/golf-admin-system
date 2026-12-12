import { Download } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { MonthNav } from "@/components/layout/month-nav";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { monthParam, parseMonthParam, shiftMonth } from "@/domain/calendar";
import { formatDuration, formatSek } from "@/domain/money";
import type { WorkCategory } from "@/domain/roles";
import { formatDayShort } from "@/domain/date-format";
import { monthProgress } from "@/domain/payroll-month";
import { reviewHref } from "@/domain/review-back";
import { addDaysToDateString, formatDateLong, formatDateShort, formatMonthYear, formatTime, localToInstant, stockholmDateOf } from "@/domain/time";
import { listWorkEntries, statusLabel, summarizeByEmployee } from "@/modules/bollplockare/server/reports";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { OVERTIME_STATUS_LABEL, listOvertimeForAdmin } from "@/server/services/overtime";
import { getTimeRules } from "@/server/services/time-rules";
import { getPayrollMonth, listShiftsWithoutTime, payrollMonthRange, registerScheduledTime } from "@/server/services/payroll";
import { PrintButton } from "@/components/ui/print-button";
import { listPayrollAdjustments } from "@/server/services/payroll-adjustments";
import { AdjustmentForm } from "./_components/adjustment-panel";
import { type MissingShiftView, MonthPanel } from "./_components/month-panel";
import { OvertimeDecisionRow, TimeRulesForm } from "./_components/overtime-panel";

export const metadata: Metadata = { title: "Godkänn tid och lön" };

const STATUS_KEYS = ["ALL", "NEEDS_REVIEW", "PRELIMINARY", "APPROVED"] as const;
const STATUS_LABEL = { ALL: "Alla", NEEDS_REVIEW: "Kräver granskning", PRELIMINARY: "Ej godkända", APPROVED: "Godkända" } as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ m?: string; status?: string; anstalld?: string; kat?: string; vecka?: string }> }) {
  const session = await requireAdminArea();
  const sp = await searchParams;
  const now = new Date();
  const ym = parseMonthParam(sp.m, now);
  const status = (STATUS_KEYS as readonly string[]).includes(sp.status ?? "") ? (sp.status as (typeof STATUS_KEYS)[number]) : "ALL";
  const category: WorkCategory | null = sp.kat === "bollplockare" ? "BOLLPLOCKARE" : sp.kat === "golfshop" ? "GOLFSHOP" : null;
  const katParam = category === "BOLLPLOCKARE" ? "bollplockare" : category === "GOLFSHOP" ? "golfshop" : undefined;
  const first = `${monthParam(ym)}-01`;
  const last = addDaysToDateString(`${monthParam(shiftMonth(ym, 1))}-01`, -1);
  const employeeId = sp.anstalld && /^[a-z0-9]{10,40}$/i.test(sp.anstalld) ? sp.anstalld : undefined;
  // Golfshopens tid läggs in automatiskt när passet är slut: här ser vi till att allt som hunnit bli klart i månaden finns med.
  await registerScheduledTime(getDb(), null, { from: first, to: last < stockholmDateOf(now) ? last : stockholmDateOf(now) }, now).catch(() => undefined);
  // Utan filter är de två listorna identiska: läs då lönetiden en gång.
  const monthRows = await listWorkEntries(getDb(), toActor(session), { from: first, to: last, status: "ALL", category: null });
  const rows = status === "ALL" && !employeeId && !category ? monthRows : await listWorkEntries(getDb(), toActor(session), { from: first, to: last, status, employeeId, category });
  const summary = summarizeByEmployee(rows);
  // En person med två arbetsplatser har två rader: visa vilken arbetsplats raden gäller.
  const nameCount = new Map<string, number>();
  for (const s of summary) nameCount.set(s.employeeName, (nameCount.get(s.employeeName) ?? 0) + 1);
  const summaryName = (s: (typeof summary)[number]) => ((nameCount.get(s.employeeName) ?? 0) > 1 ? `${s.employeeName} (${s.category === "GOLFSHOP" ? "Golfshop" : "Bollplockare"})` : s.employeeName);
  const payrollMonth = await getPayrollMonth(getDb(), ym.year, ym.month);
  // Pass som passerat utan någon tid hittas via passet: en bollplockare som aldrig checkat in har ingen registrering att titta på.
  const withoutTime = payrollMonth.status === "LOCKED" ? [] : await listShiftsWithoutTime(getDb(), toActor(session), { from: first, to: last }, now);
  const missingViews: MissingShiftView[] = withoutTime.slice(0, 30).map((m) => ({
    shiftId: m.shiftId,
    name: m.employeeName,
    group: m.category === "GOLFSHOP" ? "Golfshop" : "Bollplockare",
    dateLabel: formatDateLong(m.startsAt),
    plannedStart: formatTime(m.startsAt).replace(".", ":"),
    plannedEnd: formatTime(m.endsAt).replace(".", ":"),
  }));
  const progress = monthProgress(monthRows, { monthEnded: now >= localToInstant(payrollMonthRange(ym.year, ym.month).nextFirst, "00:00"), locked: payrollMonth.status === "LOCKED", missingTime: withoutTime.length });
  const [overtime, rules] = await Promise.all([listOvertimeForAdmin(getDb(), toActor(session)), getTimeRules(getDb())]);
  const adjustments = payrollMonth.status === "LOCKED" ? await listPayrollAdjustments(getDb(), toActor(session), ym.year, ym.month) : [];
  const adjustmentMinutes = adjustments.reduce((n, a) => n + a.minutesDelta, 0);
  const adjustmentOre = adjustments.reduce((n, a) => n + a.amountDeltaOre, 0);
  const qs = (over: Record<string, string | undefined>) => {
    const merged: Record<string, string | undefined> = { m: monthParam(ym), status, ...(katParam ? { kat: katParam } : {}), ...(employeeId ? { anstalld: employeeId } : {}), ...over };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v); // utelämnade värden (undefined) tas bort, inte skrivs som texten "undefined"
    return p.toString();
  };
  const exportHref = `/admin/rapporter/export?${qs({})}`;
  const excelHref = `${exportHref}&format=xlsx`;

  return (
    <>
      <PageHeader
        title="Godkänn tid och lön"
        description={`Registrerad och godkänd arbetstid · ${formatMonthYear(ym.year, ym.month)}`}
        actions={<><MonthNav basePath="/admin/rapporter" params={{ status, ...(katParam ? { kat: katParam } : {}) }} ym={ym} now={now} /><a href={excelHref} className={buttonVariants({ variant: "secondary" })}><Download className="size-4" aria-hidden /> Ladda ner Excel</a><a href={`${exportHref}&format=csv`} className={buttonVariants({ variant: "secondary" })}>CSV</a><Link href="/admin/rapporter/arkiv" className={buttonVariants({ variant: "secondary" })}>Arkiv</Link><PrintButton /></>}
      />
      <div className="mb-4 flex flex-wrap gap-2" role="navigation" aria-label="Filter">
        {STATUS_KEYS.map((k) => (
          <Link key={k} href={`/admin/rapporter?${qs({ status: k })}`} aria-current={status === k ? "page" : undefined} className={status === k ? "rounded-full bg-brand-700 px-3.5 py-1.5 text-sm font-medium text-white" : "rounded-full border border-line bg-white px-3.5 py-1.5 text-sm font-medium text-ink-muted hover:bg-brand-50"}>{STATUS_LABEL[k]}</Link>
        ))}
        <span className="ml-auto flex flex-wrap gap-2">
          {([[undefined, "Alla grupper"], ["golfshop", "Golfshop"], ["bollplockare", "Bollplockare"]] as const).map(([k, label]) => (
            <Link key={label} href={`/admin/rapporter?${qs({ kat: k })}`} aria-current={katParam === k ? "page" : undefined} className={katParam === k ? "rounded-full bg-brand-700 px-3.5 py-1.5 text-sm font-medium text-white" : "rounded-full border border-line bg-white px-3.5 py-1.5 text-sm font-medium text-ink-muted hover:bg-brand-50"}>{label}</Link>
          ))}
        </span>
      </div>

      <Card className="mb-6">
        <CardContent className="flex flex-col gap-3 p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-semibold">Månadens arbetstid</h2>
            {payrollMonth.status === "LOCKED" ? <Badge tone="success">Låst</Badge> : <Badge tone="neutral">Öppen</Badge>}
            {payrollMonth.status === "LOCKED" && payrollMonth.lockedAt ? (
              <span className="text-sm text-ink-muted">Låst {formatDateShort(payrollMonth.lockedAt)} av {payrollMonth.lockedBy ?? "–"} · {formatDuration(payrollMonth.totalApprovedMinutes ?? 0)} · {formatSek(payrollMonth.totalCompensationOre ?? 0)}</span>
            ) : null}
          </div>
          {payrollMonth.status === "LOCKED" ? (
            <p className="text-sm text-ink-muted">Månaden är låst: ingen tid kan godkännas eller ändras. Hittar du ett fel hos någon gör du en justering nedan. Har inga justeringar gjorts kan du också öppna månaden igen.</p>
          ) : (
            <p className="text-sm text-ink-muted">Så här går det till: tiderna läggs in av sig själva, du godkänner dem, och när månaden är slut låser du den så att lönen kan skickas.</p>
          )}
          <MonthPanel month={monthParam(ym)} progress={progress} missing={missingViews} reviewHref={`/admin/rapporter?${qs({ status: "NEEDS_REVIEW", kat: undefined })}`} />
          {payrollMonth.status === "LOCKED" ? (
            <p className="text-sm text-ink-muted">
              <a href={`/admin/rapporter/export?m=${monthParam(ym)}&format=paxml`} className="font-medium text-brand-700 hover:underline">Ladda ner PAXml till lönesystemet</a>
              {" "}· Godkända timmar per person och dag (tidkod ARB). Alla med tid behöver ett anställningsnummer under Personal. Semesterersättningen räknar lönesystemet själv; Excel visar den som kontroll. Justeringar efter låsningen följer inte med i PAXml utan läggs in för hand.
            </p>
          ) : null}
        </CardContent>
      </Card>

      {payrollMonth.status === "LOCKED" ? (
        <Card className="mb-6">
          <CardContent className="flex flex-col gap-4 p-5">
            <div>
              <h2 className="text-base font-semibold">Rätta en persons tid efter att månaden låsts</h2>
              <p className="mt-1 text-sm text-ink-muted">Har du hittat ett fel hos en person? Lägg till eller dra av minuter här, så behöver du inte öppna hela månaden. Personen får en notis och justeringen syns i exporten. Den kan inte tas bort, så ett misstag rättas med en ny justering åt andra hållet.</p>
            </div>
            {adjustments.length > 0 ? (
              <TableWrap className="shadow-none">
                <Table>
                  <thead><tr><Th>Person</Th><Th>Datum</Th><Th align="right">Tid</Th><Th align="right">Belopp</Th><Th>Anledning</Th><Th>Av</Th></tr></thead>
                  <tbody>
                    {adjustments.map((a) => (
                      <tr key={a.id}>
                        <Td className="font-medium">{a.employeeName}</Td><Td className="tabular-nums">{formatDayShort(a.date, stockholmDateOf(now))}</Td>
                        <Td align="right" className="tabular-nums">{a.minutesDelta > 0 ? "+" : "−"}{formatDuration(Math.abs(a.minutesDelta))}</Td>
                        <Td align="right" className="tabular-nums">{a.amountDeltaOre > 0 ? "+" : "−"}{formatSek(Math.abs(a.amountDeltaOre))}</Td>
                        <Td>{a.reason}</Td><Td className="text-ink-muted">{a.createdBy} · {formatDateShort(a.createdAt)}</Td>
                      </tr>
                    ))}
                    <tr className="font-semibold"><Td>Summa justeringar</Td><Td /><Td align="right" className="tabular-nums">{adjustmentMinutes > 0 ? "+" : adjustmentMinutes < 0 ? "−" : ""}{formatDuration(Math.abs(adjustmentMinutes))}</Td><Td align="right" className="tabular-nums">{adjustmentOre > 0 ? "+" : adjustmentOre < 0 ? "−" : ""}{formatSek(Math.abs(adjustmentOre))}</Td><Td /><Td /></tr>
                  </tbody>
                </Table>
              </TableWrap>
            ) : null}
            <AdjustmentForm month={monthParam(ym)} last={last} employees={summary.map((s) => ({ id: s.employeeId, name: summaryName(s) }))} />
          </CardContent>
        </Card>
      ) : null}

      {summary.length > 0 ? (
        <Card className="mb-6 overflow-hidden">
          <h2 className="border-b border-line px-5 py-3 text-base font-semibold">Månadens sammanställning per person</h2>
          <TableWrap className="rounded-none border-0 shadow-none">
            <Table>
              <thead><tr><Th>Anställd</Th><Th align="right">Pass</Th><Th align="right">Registrerat</Th><Th align="right">Godkänt</Th><Th align="right">Väntar</Th><Th align="right">Granskning</Th><Th align="right">Ersättning (godkänd tid)</Th></tr></thead>
              <tbody>
                {summary.map((s) => (
                  <tr key={s.employeeId}>
                    <Td className="font-medium"><Link href={`/admin/rapporter?${qs({ anstalld: s.employeeId })}`} className="text-brand-800 hover:underline">{summaryName(s)}</Link> <Link href={`/admin/rapporter/person/${s.employeeId}?m=${monthParam(ym)}`} className="ml-2 text-xs font-normal text-ink-muted underline">Månadsrapport</Link></Td>
                    <Td align="right">{s.sessions}</Td><Td align="right">{formatDuration(s.registeredMinutes)}</Td><Td align="right">{formatDuration(s.approvedMinutes)}</Td>
                    <Td align="right">{formatDuration(s.pendingMinutes)}</Td><Td align="right">{s.needsReview || "–"}</Td><Td align="right">{s.compensationOre ? formatSek(s.compensationOre) : "–"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </TableWrap>
        </Card>
      ) : null}

      {rows.length === 0 ? (
        <Card><EmptyState title="Inga registreringar">Det finns inga arbetspass med de här filtren. Bollplockarnas tid registreras när de klockar ut, och Golfshops tid hämtas från schemat (steg 1 i Månadens arbetstid) när månaden är öppen.</EmptyState></Card>
      ) : (
        <TableWrap>
          <Table>
            <thead><tr><Th>Anställd</Th><Th>Datum</Th><Th>Kategori</Th><Th>Stängning</Th><Th>In</Th><Th>Ut</Th><Th align="right">Total</Th><Th align="right">Rast</Th><Th align="right">Registrerad</Th><Th align="right">Godkänd</Th><Th>Status</Th><Th /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.entryId}>
                  <Td className="font-medium">{r.employeeName}</Td><Td className="tabular-nums">{formatDayShort(r.workDate, stockholmDateOf(now))}</Td><Td>{r.category === "BOLLPLOCKARE" ? "Bollplockare" : "Golfshop"}</Td>
                  <Td className="tabular-nums">{r.closeTime?.replace(":", ".") ?? "–"}</Td>
                  <Td className="tabular-nums">{r.startedAt ? formatTime(r.startedAt) : "–"}</Td><Td className="tabular-nums">{r.endedAt ? formatTime(r.endedAt) : "Pågår"}</Td>
                  <Td align="right">{r.totalMinutes !== null ? formatDuration(r.totalMinutes) : "–"}</Td><Td align="right">{r.pausedMinutes ? `${r.pausedMinutes} min` : "–"}</Td>
                  <Td align="right" className="font-medium">{formatDuration(r.registeredMinutes)}</Td><Td align="right">{r.approvedMinutes !== null ? formatDuration(r.approvedMinutes) : "–"}</Td>
                  <Td>{r.open ? <Badge tone="info">Pågår</Badge> : r.needsReview ? <Badge tone="warning">Kräver granskning</Badge> : <Badge tone={r.approvedMinutes !== null ? "success" : "neutral"}>{statusLabel(r.status)}</Badge>}{r.corrected ? <Badge tone="neutral" className="ml-1">Korrigerad</Badge> : null}</Td>
                  <Td><Link href={reviewHref(r.entryId, `/admin/rapporter?${qs({})}`)} className="text-brand-700 hover:underline">Granska</Link></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </TableWrap>
      )}
      {overtime.pending.length > 0 || overtime.recent.length > 0 ? (
        <Card id="extra-tid" className={`mt-6 ${overtime.pending.length > 0 ? "border-2 border-brand-200" : ""}`}>
          <CardContent className="p-0">
            <h2 className="border-b border-line px-4 py-3 text-base font-semibold">Extra tid att godkänna ({overtime.pending.length})</h2>
            {overtime.pending.length === 0 ? <p className="px-4 py-3 text-sm text-ink-muted">Inget väntar på svar.</p> : (
              <ul className="divide-y divide-line">{overtime.pending.map((r) => <OvertimeDecisionRow key={r.id} id={r.id} name={r.employeeName} label={r.shiftLabel} minutes={r.minutes} note={r.note} />)}</ul>
            )}
            {overtime.recent.length > 0 ? (
              <details className="border-t border-line px-4 py-3 text-sm">
                <summary className="cursor-pointer text-ink-muted">Senaste svar ({overtime.recent.length})</summary>
                <ul className="mt-2 flex flex-col gap-1">
                  {overtime.recent.map((r) => <li key={r.id}>{r.employeeName}, {r.shiftLabel}, {r.minutes} min: <b>{OVERTIME_STATUS_LABEL[r.status]}</b>{r.decisionComment ? ` (${r.decisionComment})` : ""}</li>)}
                </ul>
              </details>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <details className="mt-6 rounded-card border border-line bg-white shadow-card">
        <summary className="cursor-pointer px-5 py-3 text-sm font-medium">Regler för obetald rast{rules.breakMinutes > 0 ? ` · pass på minst ${rules.breakAfterMinutes / 60} timmar får ${rules.breakMinutes} min avdraget` : " · ingen automatisk rast"}</summary>
        <div className="border-t border-line p-5">
          <p className="mb-3 text-sm text-ink-muted">Golfshopens tid kommer från schemat. Här kan du låta systemet dra av en obetald rast automatiskt för långa pass.</p>
          <TimeRulesForm afterHours={rules.breakAfterMinutes / 60} breakMinutes={rules.breakMinutes} />
        </div>
      </details>

      <Notice tone="info" title="Så läses rapporten" className="mt-6">Registrerad tid kommer från bollplockarnas incheckning och utcheckning minus pauser. Den är preliminär tills du godkänner eller korrigerar den. Varje korrigering sparas med ursprungsvärde, nytt värde, anledning, vem och när. Golfshops tid kommer från schemat (avslutade, publicerade pass hos anställda med timlön) och godkänns på samma sätt. Fast lön och administratörer ingår inte.</Notice>
    </>
  );
}
