import { buildPaxml } from "@/domain/payroll-export";
import { can } from "@/domain/roles";
import { dbDateToString } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { PrismaClient } from "@/server/db-client";
import { ConflictError, ForbiddenError } from "@/server/errors";
import type { Actor } from "./pay-rates";

/**
 * PAXml-export av en LÅST månad (src/domain/payroll-export.ts beskriver formatet). Bygger på det frysta underlaget
 * (PayrollReportLine), så filen är exakt det som låstes. Justeringar efter låsningen följer INTE med: de syns i Excel/CSV
 * och läggs in manuellt i lönesystemet (annars kan samma timmar komma in två gånger om filen läses in igen).
 */
export type PaxmlExport = { ok: true; xml: string; employees: number; days: number } | { ok: false; reason: "NOT_LOCKED" } | { ok: false; reason: "MISSING_NUMBERS"; names: string[] };

export async function exportLockedMonthPaxml(db: PrismaClient, actor: Actor, input: { year: number; month: number; timeCode?: string; now?: Date }): Promise<PaxmlExport> {
  if (!can(actor.role, "worktime:approve")) throw new ForbiddenError("Endast Admin får exportera löneunderlag.");
  const report = await db.monthlyPayrollReport.findUnique({ where: { year_month: { year: input.year, month: input.month } }, select: { id: true, status: true } });
  if (!report || report.status !== "LOCKED") return { ok: false, reason: "NOT_LOCKED" };
  const lines = await db.payrollReportLine.findMany({
    where: { reportId: report.id, approvedMinutes: { gt: 0 } },
    select: { workDate: true, approvedMinutes: true, employeeName: true, employee: { select: { payrollEmployeeNumber: true } } },
  });
  const missing = [...new Set(lines.filter((l) => !l.employee.payrollEmployeeNumber).map((l) => l.employeeName))].sort((a, b) => a.localeCompare(b, "sv"));
  if (missing.length) return { ok: false, reason: "MISSING_NUMBERS", names: missing };
  const paxLines = lines.map((l) => ({ payrollEmployeeNumber: l.employee.payrollEmployeeNumber!, date: dbDateToString(l.workDate), minutes: l.approvedMinutes }));
  const xml = buildPaxml({ lines: paxLines, exportedAt: input.now ?? new Date(), timeCode: input.timeCode });
  const employees = new Set(paxLines.map((l) => l.payrollEmployeeNumber)).size;
  const days = new Set(paxLines.map((l) => `${l.payrollEmployeeNumber}|${l.date}`)).size;
  if (employees === 0) throw new ConflictError("Månaden har ingen godkänd tid att exportera.");
  await writeAudit(db, { actorId: actor.id, action: "PAYROLL_EXPORTED", entityType: "MonthlyPayrollReport", entityId: report.id, metadata: { format: "PAXML", employees, days } });
  return { ok: true, xml, employees, days };
}
