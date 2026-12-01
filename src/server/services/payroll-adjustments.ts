import { z } from "zod";
import { compensationOre } from "@/domain/money";
import { resolveRateForDate } from "@/domain/pay-rates";
import { can } from "@/domain/roles";
import { dateStringToDbDate, dbDateToString, formatDateShort, localToInstant } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { fullName, toRatePeriods } from "@/server/queries/mappers";
import { notify } from "./notifications";
import type { Actor } from "./pay-rates";
import { payrollMonthRange } from "./payroll";

/**
 * Rättning av en enskild persons tid i en LÅST månad, utan att öppna hela månaden.
 *
 * Den låsta rapporten (och dess frysta rader) ändras aldrig. I stället läggs en spårbar justering till: ett antal minuter (plus eller minus)
 * som värderas med den timlön som gällde det valda datumet. Justeringen kan aldrig tas bort eller ändras (ett misstag rättas med en ny
 * justering åt andra hållet), den syns i månadens rapport och i CSV-exporten, och personen får en notis.
 */
export type AdjustmentRow = {
  id: string;
  employeeId: string;
  employeeName: string;
  category: "GOLFSHOP" | "BOLLPLOCKARE";
  date: string;
  minutesDelta: number;
  amountDeltaOre: number;
  reason: string;
  createdBy: string;
  createdAt: Date;
};

const schema = z.object({
  employeeId: z.string().min(1, "Välj person."),
  minutesDelta: z.number({ error: "Ange antal minuter." }).int("Minuter ska vara ett heltal.").refine((n) => n !== 0, "Ändringen kan inte vara 0 minuter.").refine((n) => Math.abs(n) <= 24 * 60, "Högst 24 timmar per justering."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ange ett datum."),
  reason: z.string().trim().min(5, "Ange en anledning (minst 5 tecken).").max(300),
});

export async function addPayrollAdjustment(
  db: PrismaClient,
  actor: Actor,
  input: { year: number; month: number; employeeId: string; minutesDelta: number; date?: string; reason: string },
  now: Date = new Date(),
): Promise<AdjustmentRow> {
  if (!can(actor.role, "payroll:approve")) throw new ForbiddenError("Endast Admin får justera en låst månad.");
  const { first, last } = payrollMonthRange(input.year, input.month);
  const parsed = schema.safeParse({ ...input, date: input.date || last });
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Ogiltiga uppgifter.");
  const { employeeId, minutesDelta, date, reason } = parsed.data;
  if (date < first || date > last) throw new ValidationError("Datumet måste ligga i den låsta månaden.");

  const report = await db.monthlyPayrollReport.findUnique({ where: { year_month: { year: input.year, month: input.month } } });
  if (!report || report.status !== "LOCKED") throw new ValidationError("Månaden är inte låst. Rätta direkt i registreringen i stället.");

  const employee = await db.employee.findUnique({ where: { id: employeeId }, include: { payRates: true } });
  if (!employee) throw new NotFoundError("Personen finns inte.");
  if (!employee.hourlyPaid) throw new ValidationError("Personen ingår inte i timlön. Det finns ingen ersättning att justera.");
  const rate = resolveRateForDate(toRatePeriods(employee.payRates), date);
  if (!rate) throw new ValidationError(`Timlön saknas för ${fullName(employee)} den ${date}. Lägg in timlön först.`);
  const amountDeltaOre = (minutesDelta < 0 ? -1 : 1) * compensationOre(Math.abs(minutesDelta), rate.hourlyRateOre);

  const row = await db.$transaction(async (tx) => {
    const a = await tx.payrollAdjustment.create({
      data: { reportId: report.id, employeeId, minutesDelta, amountDeltaOre, reason, effectiveDate: dateStringToDbDate(date), createdById: actor.id, createdAt: now },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: "PAYROLL_ADJUSTED",
      entityType: "MonthlyPayrollReport",
      entityId: report.id,
      after: { employeeId, minutesDelta, amountDeltaOre, date },
      metadata: { year: input.year, month: input.month },
    });
    if (employee.userId) {
      const h = Math.floor(Math.abs(minutesDelta) / 60);
      const m = Math.abs(minutesDelta) % 60;
      await notify(tx, {
        userIds: [employee.userId],
        type: "WORKTIME_CORRECTED",
        title: "Din tid för en tidigare månad har justerats",
        body: `Admin ${minutesDelta > 0 ? "lade till" : "drog av"} ${h > 0 ? `${h} h ` : ""}${m} min för ${formatDateShort(localToInstant(date, "12:00"))}. Anledning: ${reason}`,
        linkPath: "/golfshop/timmar",
        entityType: "PayrollAdjustment",
        entityId: a.id,
      });
    }
    return a;
  });
  return {
    id: row.id,
    employeeId,
    employeeName: fullName(employee),
    category: employee.category,
    date,
    minutesDelta,
    amountDeltaOre,
    reason,
    createdBy: actor.id,
    createdAt: row.createdAt,
  };
}

/** Justeringar för en månad (nyast sist). Bara Admin. */
export async function listPayrollAdjustments(db: DbClient, actor: Actor, year: number, month: number): Promise<AdjustmentRow[]> {
  if (!can(actor.role, "payroll:read:all")) throw new ForbiddenError();
  const rows = await db.payrollAdjustment.findMany({
    where: { report: { year, month } },
    include: { employee: { select: { firstName: true, lastName: true, category: true } }, createdBy: { select: { name: true, email: true } } },
    orderBy: { createdAt: "asc" },
  });
  const { last } = payrollMonthRange(year, month);
  return rows.map((r) => ({
    id: r.id,
    employeeId: r.employeeId,
    employeeName: fullName(r.employee),
    category: r.employee.category,
    date: r.effectiveDate ? dbDateToString(r.effectiveDate) : last,
    minutesDelta: r.minutesDelta,
    amountDeltaOre: r.amountDeltaOre,
    reason: r.reason,
    createdBy: r.createdBy.name ?? r.createdBy.email,
    createdAt: r.createdAt,
  }));
}
