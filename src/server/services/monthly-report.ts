import { type WorkCategory, can } from "@/domain/roles";
import { dateStringToDbDate, formatMonthYear, stockholmDateOf, stockholmYearMonth } from "@/domain/time";
import { type WorkEntryRow, listWorkEntries, summarizeByEmployee, workEntriesToSheet } from "@/modules/bollplockare/server/reports";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import { type XlsxSheet, buildXlsx } from "@/server/xlsx";
import { HOLIDAY_PAY_PERCENT, holidayPayOre } from "@/domain/payroll-export";
import { adminUserIds, notify } from "./notifications";
import type { Actor } from "./pay-rates";
import { type AdjustmentRow, listPayrollAdjustments } from "./payroll-adjustments";
import { getPayrollMonth, payrollMonthRange, registerScheduledTime } from "./payroll";

/**
 * Månadsrapporter. En individuell rapport per anställning och månad, en samlad för hela verksamheten, ett arkiv över låsta månader
 * och automatik vid månadsskiftet. Rapporterna är löneunderlag: de räknas fram av godkänd tid och betalar ingenting.
 * En låst månad kan inte ändras (justeringar efter låsning visas separat), och en ändrad timlön påverkar aldrig redan godkänd tid:
 * en låst månad visar beloppen som frystes vid låsningen, och godkänd tid i en öppen månad värderas med timlönen från godkännandet
 * (se `toRows` i reports.ts).
 */
export type PersonReport = {
  employee: { id: string; name: string; category: WorkCategory; hourlyPaid: boolean; fixedSalary: boolean };
  year: number;
  month: number;
  locked: boolean;
  rows: WorkEntryRow[];
  adjustments: AdjustmentRow[];
  totals: {
    sessions: number;
    registeredMinutes: number;
    approvedMinutes: number;
    pendingMinutes: number;
    unpaidBreakMinutes: number;
    overtimeMinutes: number;
    correctedSessions: number;
    compensationOre: number;
    adjustmentMinutes: number;
    adjustmentOre: number;
    totalOre: number;
    /** De timlöner som användes under månaden (öre/timme), lägst först. */
    ratesOre: number[];
  };
};

export async function getPersonReport(db: DbClient, actor: Actor, input: { employeeId: string; year: number; month: number }): Promise<PersonReport> {
  if (!can(actor.role, "worktime:read:all")) throw new ForbiddenError();
  const e = await db.employee.findUnique({ where: { id: input.employeeId }, select: { id: true, firstName: true, lastName: true, category: true, hourlyPaid: true, fixedSalary: true } });
  if (!e) throw new NotFoundError("Personen finns inte.");
  if (!Number.isInteger(input.year) || !Number.isInteger(input.month) || input.month < 1 || input.month > 12) throw new ValidationError("Ogiltig månad.");
  const { first, last } = payrollMonthRange(input.year, input.month);
  const [rows, month, adjustmentsAll] = await Promise.all([
    listWorkEntries(db, actor, { from: first, to: last, employeeId: e.id }),
    getPayrollMonth(db, input.year, input.month),
    listPayrollAdjustments(db, actor, input.year, input.month),
  ]);
  const adjustments = adjustmentsAll.filter((a) => a.employeeId === e.id);
  // Äldst först: en rapport läses uppifrån och ned genom månaden.
  const done = rows.filter((r) => r.status !== "VOID").sort((a, b) => a.workDate.localeCompare(b.workDate) || (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0));
  const compensationOre = done.reduce((n, r) => n + (r.compensationOre ?? 0), 0);
  const adjustmentOre = adjustments.reduce((n, a) => n + a.amountDeltaOre, 0);
  return {
    employee: { id: e.id, name: fullName(e), category: e.category, hourlyPaid: e.hourlyPaid, fixedSalary: e.fixedSalary },
    year: input.year,
    month: input.month,
    locked: month.status === "LOCKED",
    rows: done,
    adjustments,
    totals: {
      sessions: done.length,
      registeredMinutes: done.reduce((n, r) => n + r.registeredMinutes, 0),
      approvedMinutes: done.reduce((n, r) => n + (r.approvedMinutes ?? 0), 0),
      pendingMinutes: done.filter((r) => r.approvedMinutes === null).reduce((n, r) => n + r.registeredMinutes, 0),
      unpaidBreakMinutes: done.reduce((n, r) => n + r.pausedMinutes, 0),
      overtimeMinutes: done.reduce((n, r) => n + r.overtimeMinutes, 0),
      correctedSessions: done.filter((r) => r.corrected).length,
      compensationOre,
      adjustmentMinutes: adjustments.reduce((n, a) => n + a.minutesDelta, 0),
      adjustmentOre,
      totalOre: compensationOre + adjustmentOre,
      ratesOre: [...new Set(done.flatMap((r) => (r.hourlyRateOre === null ? [] : [r.hourlyRateOre])))].sort((a, b) => a - b),
    },
  };
}

export type ArchiveRow = {
  year: number;
  month: number;
  lockedAt: Date | null;
  lockedBy: string | null;
  approvedMinutes: number;
  /** Ersättningen som frystes vid låsningen (exklusive justeringar, semesterersättning och arbetsgivaravgifter). */
  compensationOre: number;
  adjustments: number;
  /** Summa av justeringar efter låsningen, i ören (plus eller minus). */
  adjustmentOre: number;
};

/** Arkivet: alla låsta månader, senaste först. */
export async function listReportArchive(db: DbClient, actor: Actor): Promise<ArchiveRow[]> {
  if (!can(actor.role, "payroll:read:all")) throw new ForbiddenError();
  const reports = await db.monthlyPayrollReport.findMany({ where: { status: "LOCKED" }, orderBy: [{ year: "desc" }, { month: "desc" }], include: { _count: { select: { adjustments: true } } } });
  const sums = reports.length ? await db.payrollAdjustment.groupBy({ by: ["reportId"], where: { reportId: { in: reports.map((r) => r.id) } }, _sum: { amountDeltaOre: true } }) : [];
  const sumBy = new Map(sums.map((x) => [x.reportId, x._sum.amountDeltaOre ?? 0]));
  const out: ArchiveRow[] = [];
  for (const r of reports) {
    const m = await getPayrollMonth(db, r.year, r.month);
    out.push({ year: r.year, month: r.month, lockedAt: m.lockedAt, lockedBy: m.lockedBy, approvedMinutes: r.totalApprovedMinutes ?? 0, compensationOre: Number(r.totalCompensationOre ?? 0n), adjustments: r._count.adjustments, adjustmentOre: sumBy.get(r.id) ?? 0 });
  }
  return out;
}

/** Excel-fil för en månad (eller en person): ett blad med varje pass och ett med summa per person. */
export function buildReportWorkbook(rows: readonly WorkEntryRow[], adjustments: readonly AdjustmentRow[]): Uint8Array {
  const summary = summarizeByEmployee([...rows]);
  const adjBy = new Map<string, { minutes: number; ore: number }>();
  for (const a of adjustments) {
    const x = adjBy.get(a.employeeId) ?? { minutes: 0, ore: 0 };
    x.minutes += a.minutesDelta;
    x.ore += a.amountDeltaOre;
    adjBy.set(a.employeeId, x);
  }
  const hours = (m: number) => Math.round((m / 60) * 100) / 100;
  // Personer som bara har justeringar (inga pass i urvalet) får också en rad, så att bladen summerar till samma belopp.
  const people = [
    ...summary,
    ...[...new Map(adjustments.filter((a) => !summary.some((s) => s.employeeId === a.employeeId)).map((a) => [a.employeeId, a])).values()].map((a) => ({
      employeeId: a.employeeId, employeeName: a.employeeName, category: a.category, sessions: 0, registeredMinutes: 0, approvedMinutes: 0, pendingMinutes: 0, compensationOre: 0,
    })),
  ].sort((a, b) => a.employeeName.localeCompare(b.employeeName, "sv"));
  const sheets: XlsxSheet[] = [
    { name: "Pass", rows: workEntriesToSheet(rows, adjustments), widths: [22, 12, 14, 12, 10, 10, 10, 10, 12, 12, 12, 12, 22, 12, 12, 12, 10, 12, 12] },
    {
      name: "Summa per person",
      rows: [
        [
          "Anställd", "Arbetskategori", "Antal pass", "Registrerad tid (tim)", "Godkänd tid (tim)", "Väntar på godkännande (tim)", "Justering (tim)", "Ersättning före skatt (kr)", "Justering (kr)", "Totalt (kr)",
          `Semesterersättning ${HOLIDAY_PAY_PERCENT} % (kr)`, "Totalt inkl. semesterersättning (kr)",
        ],
        ...people.map((s) => {
          const a = adjBy.get(s.employeeId) ?? { minutes: 0, ore: 0 };
          const total = s.compensationOre + a.ore;
          const holiday = holidayPayOre(total);
          return [s.employeeName, s.category === "GOLFSHOP" ? "Golfshop" : "Bollplockare", s.sessions, hours(s.registeredMinutes), hours(s.approvedMinutes), hours(s.pendingMinutes), hours(a.minutes), s.compensationOre / 100, a.ore / 100, total / 100, holiday / 100, (total + holiday) / 100];
        }),
        [],
        [`Semesterersättningen (${HOLIDAY_PAY_PERCENT} %, procentregeln) visas som kontroll. Lönesystemet räknar den själv när timmarna läses in: lägg inte in den två gånger.`],
      ],
      widths: [24, 16, 10, 18, 16, 24, 14, 22, 14, 12, 24, 30],
    },
  ];
  return buildXlsx(sheets);
}

/**
 * Automatik vid månadsskiftet (körs av cron): de första dagarna i en månad hämtas föregående månads schemabaserade tid, och Admin får en
 * notis om att månadsrapporten är klar att granska, en gång per månad. Inget godkänns eller låses automatiskt.
 */
export async function runMonthEndSweeps(db: PrismaClient, now: Date = new Date()): Promise<{ notified: number }> {
  const today = stockholmDateOf(now);
  if (Number(today.slice(8)) > 5) return { notified: 0 };
  const cur = stockholmYearMonth(now);
  const prev = cur.month === 1 ? { year: cur.year - 1, month: 12 } : { year: cur.year, month: cur.month - 1 };
  if ((await getPayrollMonth(db, prev.year, prev.month)).status === "LOCKED") return { notified: 0 };
  const entityId = `payroll:${prev.year}-${String(prev.month).padStart(2, "0")}`;
  if (await db.notification.findFirst({ where: { type: "PAYROLL_REPORT_READY", entityType: "MonthlyPayrollReport", entityId }, select: { id: true } })) return { notified: 0 };
  const { first, last } = payrollMonthRange(prev.year, prev.month);
  await registerScheduledTime(db, null, { from: first, to: last }, now);
  const open = await db.workTimeEntry.count({ where: { workDate: { gte: dateStringToDbDate(first), lte: dateStringToDbDate(last) }, status: "PRELIMINARY" } });
  const notified = await notify(db, {
    userIds: await adminUserIds(db),
    type: "PAYROLL_REPORT_READY",
    title: `Månadsrapporten för ${formatMonthYear(prev.year, prev.month)} är klar att granska`,
    body: open > 0 ? `${open} ${open === 1 ? "registrering" : "registreringar"} väntar på godkännande. Godkänn och stäng månaden för lön.` : "Allt är godkänt. Du kan stänga månaden för lön.",
    linkPath: `/admin/rapporter?m=${prev.year}-${String(prev.month).padStart(2, "0")}`,
    entityType: "MonthlyPayrollReport",
    entityId,
    at: now,
  });
  return { notified };
}
