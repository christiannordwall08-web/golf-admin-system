import { compensationOre } from "@/domain/money";
import { rateForApprovedWork } from "@/domain/pay-rates";
import { can } from "@/domain/roles";
import { addDaysToDateString, dateStringToDbDate, dbDateToString, formatMonthYear, localToInstant, minutesBetween } from "@/domain/time";
import { approveWorkEntry } from "@/modules/bollplockare/server/reports";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/errors";
import { fullName, toRatePeriods } from "@/server/queries/mappers";
import { unpaidBreakFor } from "@/domain/time-rules";
import { isMonthLocked } from "./month-lock";
import { lockMonthRow } from "./payroll-lock";
import { notify } from "./notifications";
import type { Actor } from "./pay-rates";
import { getTimeRules } from "./time-rules";

/**
 * Löneunderlag: Golfshops tid från schemat, massgodkännande och månadslåsning.
 *  - Golfshops arbetstid är schemat: varje avslutat, publicerat och ej inställt pass hos en anställd med timlön får en preliminär
 *    registrering (WorkTimeEntry, källa SCHEDULE) som Admin sedan godkänner eller korrigerar som all annan tid.
 *  - En låst månad kan inte ändras (godkännande och korrigering stoppas i reports.ts). Låsningen fryser underlaget i
 *    MonthlyPayrollReport/PayrollReportLine med namn, timlön och belopp som de var vid låsningen. Timlönen är den som sparades när
 *    tiden godkändes (`rateForApprovedWork`), så en senare ändrad timlön eller lönetyp aldrig ändrar godkänd tid.
 *  - Låsning och ändringar av tid i samma månad utesluter varandra med ett radlås på månadens rapport (payroll-lock.ts).
 *  - Systemet beräknar löneunderlag, inte löneutbetalningar: OB, raster och tillägg ingår inte.
 */

/** Första och sista dagen i månaden samt första dagen i nästa ('YYYY-MM-DD'). */
export const payrollMonthRange = (year: number, month: number) => {
  const first = `${year}-${String(month).padStart(2, "0")}-01`;
  const nextFirst = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return { first, last: addDaysToDateString(nextFirst, -1), nextFirst };
};

export { isMonthLocked };

// ---------------------------------------------------------------------------------------------------------------------
// Golfshops tid från schemat
// ---------------------------------------------------------------------------------------------------------------------

/** Avslutade, publicerade och ej inställda Golfshop-pass hos anställda med timlön som saknar registrering. */
const unregisteredShiftsWhere = (from: string, to: string, now: Date) => ({
  category: "GOLFSHOP" as const,
  openEnded: false,
  publicationStatus: "PUBLISHED" as const,
  cancelledAt: null,
  workStatus: { notIn: ["CANCELLED", "ABSENT"] as ("CANCELLED" | "ABSENT")[] },
  localDate: { gte: dateStringToDbDate(from), lte: dateStringToDbDate(to) },
  endsAt: { lte: now },
  workTimeEntry: null,
  assignedEmployee: { hourlyPaid: true },
});

/** Antal avslutade Golfshop-pass i månaden som saknar registrering (visas för Admin innan månaden stängs). */
export async function countUnregisteredShifts(db: DbClient, year: number, month: number, now: Date = new Date()): Promise<number> {
  const { first, last } = payrollMonthRange(year, month);
  return db.shift.count({ where: unregisteredShiftsWhere(first, last, now) });
}

/**
 * Skapar preliminära registreringar för avslutade Golfshop-pass som saknar en (idempotent: kör man igen skapas inget dubbelt).
 * Hoppar över: ej publicerade, inställda och frånvarande pass, anställda utan timlön (fast lön och administratörer),
 * pass som inte är slut än, och pass i en låst månad. `actor = null` är systemet (schemalagd körning).
 */
export async function registerScheduledTime(
  db: PrismaClient,
  actor: Actor | null,
  input: { from: string; to: string },
  now: Date = new Date(),
): Promise<{ created: number; skippedLocked: number }> {
  if (actor && !can(actor.role, "worktime:approve")) throw new ForbiddenError("Endast Admin får hämta tid från schemat.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.from) || !/^\d{4}-\d{2}-\d{2}$/.test(input.to) || input.from > input.to) throw new ValidationError("Ogiltigt datumintervall.");

  const shifts = await db.shift.findMany({
    where: unregisteredShiftsWhere(input.from, input.to, now),
    select: { id: true, assignedEmployeeId: true, localDate: true, startsAt: true, endsAt: true },
    orderBy: { startsAt: "asc" },
  });

  let created = 0;
  let skippedLocked = 0;
  const rules = await getTimeRules(db);
  const lockedCache = new Map<string, boolean>();
  for (const s of shifts) {
    const date = dbDateToString(s.localDate);
    const key = date.slice(0, 7);
    if (!lockedCache.has(key)) lockedCache.set(key, await isMonthLocked(db, Number(key.slice(0, 4)), Number(key.slice(5, 7))));
    if (lockedCache.get(key)) {
      skippedLocked++;
      continue;
    }
    const minutes = minutesBetween(s.startsAt, s.endsAt);
    const unpaidBreak = unpaidBreakFor(minutes, rules);
    try {
      // Radlåset på månaden gör att en samtidig låsning inte kan frysa underlaget medan registreringen skapas.
      const ok = await db.$transaction(async (tx) => {
        if ((await lockMonthRow(tx, Number(key.slice(0, 4)), Number(key.slice(5, 7)), "share")).status === "LOCKED") return false;
        await tx.workTimeEntry.create({
          data: {
            shiftId: s.id,
            employeeId: s.assignedEmployeeId,
            workDate: s.localDate,
            category: "GOLFSHOP",
            source: "SCHEDULE",
            status: "PRELIMINARY",
            scheduledStartsAt: s.startsAt,
            scheduledEndsAt: s.endsAt,
            scheduledMinutes: minutes,
            registeredStartsAt: s.startsAt,
            registeredEndsAt: s.endsAt,
            registeredMinutes: minutes - unpaidBreak,
            unpaidBreakMinutes: unpaidBreak,
          },
        });
        return true;
      });
      if (!ok) {
        skippedLocked++;
        continue;
      }
      created++;
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") continue; // en samtidig körning hann före
      throw e;
    }
  }
  if (created > 0) {
    await writeAudit(db, { actorId: actor?.id ?? null, action: "SCHEDULE_TIME_REGISTERED", entityType: "WorkTimeEntry", metadata: { from: input.from, to: input.to, created } });
  }
  return { created, skippedLocked };
}

// ---------------------------------------------------------------------------------------------------------------------
// Massgodkännande
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Godkänner alla avslutade, preliminära registreringar i intervallet som INTE kräver granskning (alltså inga geografiska
 * avvikelser eller andra flaggor). Det som kräver granskning lämnas åt Admin att granska ett och ett.
 */
export async function approveAllCleanEntries(
  db: PrismaClient,
  actor: Actor,
  input: { from: string; to: string },
  now: Date = new Date(),
): Promise<{ approved: number; leftForReview: number }> {
  if (!can(actor.role, "worktime:approve")) throw new ForbiddenError("Endast Admin får godkänna arbetstid.");
  const entries = await db.workTimeEntry.findMany({
    where: {
      status: "PRELIMINARY",
      registeredEndsAt: { not: null, lte: now },
      workDate: { gte: dateStringToDbDate(input.from), lte: dateStringToDbDate(input.to) },
    },
    select: { id: true, bollplockareSession: { select: { needsReview: true } } },
  });
  let approved = 0;
  let leftForReview = 0;
  for (const e of entries) {
    if (e.bollplockareSession?.needsReview) {
      leftForReview++;
      continue;
    }
    try {
      await approveWorkEntry(db, actor, e.id, now);
      approved++;
    } catch (err) {
      if (err instanceof ConflictError) {
        leftForReview++; // låst månad eller ändrad under tiden
        continue;
      }
      throw err;
    }
  }
  if (approved > 0) await writeAudit(db, { actorId: actor.id, action: "WORKTIME_APPROVED_IN_BULK", entityType: "WorkTimeEntry", metadata: { ...input, approved, leftForReview } });
  return { approved, leftForReview };
}

// ---------------------------------------------------------------------------------------------------------------------
// Månadslåsning
// ---------------------------------------------------------------------------------------------------------------------

export type PayrollMonthStatus = {
  status: "OPEN" | "LOCKED";
  lockedAt: Date | null;
  lockedBy: string | null;
  totalApprovedMinutes: number | null;
  totalCompensationOre: number | null;
};

export async function getPayrollMonth(db: DbClient, year: number, month: number): Promise<PayrollMonthStatus> {
  const r = await db.monthlyPayrollReport.findUnique({ where: { year_month: { year, month } }, include: { lockedBy: { select: { name: true, email: true, employees: { select: { firstName: true, lastName: true }, take: 1 } } } } });
  if (!r || r.status !== "LOCKED") return { status: "OPEN", lockedAt: null, lockedBy: null, totalApprovedMinutes: null, totalCompensationOre: null };
  return {
    status: "LOCKED",
    lockedAt: r.lockedAt,
    lockedBy: r.lockedBy ? (r.lockedBy.employees[0] ? `${r.lockedBy.employees[0].firstName} ${r.lockedBy.employees[0].lastName}`.trim() : (r.lockedBy.name ?? r.lockedBy.email)) : null,
    totalApprovedMinutes: r.totalApprovedMinutes,
    totalCompensationOre: r.totalCompensationOre === null ? null : Number(r.totalCompensationOre),
  };
}

/**
 * Låser en avslutad månad och fryser löneunderlaget. Först hämtas Golfshop-pass som saknar registrering från schemat (annars blir
 * ett glömt pass obetalt utan varning). Kräver sedan att alla registreringar är godkända eller korrigerade (inga pågående eller
 * preliminära), att ingen rapport om extra tid väntar på svar och att alla med timlön har en timlön för dagen. Annars listas vad som hindrar.
 * Kontrollerna, läsningen av registreringarna och låsningen sker i en transaktion med radlås på månaden.
 */
export async function lockPayrollMonth(db: PrismaClient, actor: Actor, input: { year: number; month: number }, now: Date = new Date()): Promise<{ lines: number; totalApprovedMinutes: number; totalCompensationOre: number }> {
  if (!can(actor.role, "payroll:approve")) throw new ForbiddenError("Endast Admin får låsa en månad.");
  const { year, month } = input;
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) throw new ValidationError("Ogiltig månad.");
  const { first, last, nextFirst } = payrollMonthRange(year, month);
  if (now < localToInstant(nextFirst, "00:00")) throw new ValidationError("Månaden är inte slut än och kan inte låsas.");
  if (await isMonthLocked(db, year, month)) throw new ConflictError("Månaden är redan låst.");
  const fetched = await registerScheduledTime(db, actor, { from: first, to: last }, now);
  const range = { gte: dateStringToDbDate(first), lte: dateStringToDbDate(last) };

  return db.$transaction(async (tx) => {
    const row = await lockMonthRow(tx, year, month, "update");
    if (row.status === "LOCKED") throw new ConflictError("Månaden är redan låst.");

    const entries = await tx.workTimeEntry.findMany({
      where: { workDate: range },
      include: { employee: { include: { payRates: true } }, shift: { select: { originalEmployee: { select: { firstName: true, lastName: true } }, originalEmployeeId: true } } },
      orderBy: [{ workDate: "asc" }, { scheduledStartsAt: "asc" }],
    });
    const pendingOvertime = await tx.overtimeRequest.count({ where: { status: "PENDING", workDate: range } });

    const open = entries.filter((e) => e.registeredEndsAt === null).length;
    const preliminary = entries.filter((e) => e.registeredEndsAt !== null && e.status === "PRELIMINARY").length;
    const problems: string[] = [];
    if (open > 0) problems.push(`${open} pågående registrering${open === 1 ? "" : "ar"}`);
    if (preliminary > 0) {
      const note = fetched.created > 0 ? ` (varav ${fetched.created} Golfshop-pass som saknade registrering och hämtades från schemat nu)` : "";
      problems.push(`${preliminary} ej godkänd${preliminary === 1 ? "" : "a"} registrering${preliminary === 1 ? "" : "ar"}${note}`);
    }
    if (pendingOvertime > 0) problems.push(`${pendingOvertime} ${pendingOvertime === 1 ? "rapport" : "rapporter"} om extra tid som väntar på svar`);
    if (problems.length) throw new ValidationError(`Månaden kan inte låsas: ${problems.join(", ")}. Godkänn, korrigera eller besvara dem först.`);

    const approved = entries.filter((e) => (e.status === "APPROVED" || e.status === "CORRECTED") && e.approvedMinutes !== null);
    const missingRate = new Set<string>();
    const lines = approved.flatMap((e) => {
      const rate = rateForApprovedWork(toRatePeriods(e.employee.payRates), { payRateId: e.payRateId, workDate: dbDateToString(e.workDate), hourlyPaid: e.employee.hourlyPaid });
      if (!rate) {
        if (e.employee.hourlyPaid) missingRate.add(fullName(e.employee));
        return []; // fast lön eller ingår inte i timlön: ingen ersättningsrad
      }
      const originalName = e.shift.originalEmployeeId !== e.employeeId ? fullName(e.shift.originalEmployee) : null;
      return [{ e, rate, comp: compensationOre(e.approvedMinutes!, rate.hourlyRateOre), originalName }];
    });
    if (missingRate.size > 0) throw new ValidationError(`Månaden kan inte låsas: timlön saknas för ${[...missingRate].sort().join(", ")}.`);

    const totalApprovedMinutes = approved.reduce((n, e) => n + (e.approvedMinutes ?? 0), 0);
    const totalCompensationOre = lines.reduce((n, l) => n + l.comp, 0);

    const report = await tx.monthlyPayrollReport.update({
      where: { id: row.id },
      data: { status: "LOCKED", totalApprovedMinutes, totalCompensationOre: BigInt(totalCompensationOre), approvedAt: now, approvedById: actor.id, lockedAt: now, lockedById: actor.id },
    });
    await tx.payrollReportLine.deleteMany({ where: { reportId: report.id } });
    await tx.payrollReportLine.createMany({
      data: lines.map((l) => ({
        reportId: report.id,
        workTimeEntryId: l.e.id,
        shiftId: l.e.shiftId,
        employeeId: l.e.employeeId,
        employeeName: fullName(l.e.employee),
        category: l.e.category,
        workDate: l.e.workDate,
        scheduledStartsAt: l.e.scheduledStartsAt,
        scheduledEndsAt: l.e.scheduledEndsAt,
        scheduledMinutes: l.e.scheduledMinutes,
        approvedMinutes: l.e.approvedMinutes!,
        hourlyRateOre: l.rate.hourlyRateOre,
        compensationOre: l.comp,
        originalEmployeeName: l.originalName,
      })),
    });
    await writeAudit(tx, { actorId: actor.id, action: "PAYROLL_MONTH_LOCKED", entityType: "MonthlyPayrollReport", entityId: report.id, after: { year, month, lines: lines.length, totalApprovedMinutes, totalCompensationOre } });
    // Personalen får veta att månaden är klar: deras godkända tid är nu underlag för lön. Ingen utbetalning görs av systemet.
    const perPerson = new Map<string, { category: "GOLFSHOP" | "BOLLPLOCKARE"; minutes: number }>();
    for (const l of lines) {
      if (!l.e.employee.userId) continue;
      const p = perPerson.get(l.e.employee.userId + l.e.category) ?? { category: l.e.category, minutes: 0 };
      p.minutes += l.e.approvedMinutes ?? 0;
      perPerson.set(l.e.employee.userId + l.e.category, p);
    }
    for (const [key, p] of perPerson) {
      await notify(tx, {
        userIds: [key.slice(0, key.length - p.category.length)],
        type: "PAYROLL_REPORT_READY",
        title: `Din tid för ${formatMonthYear(year, month)} är klar`,
        body: `Godkänd tid: ${Math.floor(p.minutes / 60)} h ${p.minutes % 60} min. Admin har stängt månaden för lön.`,
        linkPath: `/${p.category === "BOLLPLOCKARE" ? "bollplockare" : "golfshop"}/timmar?m=${year}-${String(month).padStart(2, "0")}`,
        entityType: "MonthlyPayrollReport",
        entityId: report.id,
        at: now,
      });
    }
    return { lines: lines.length, totalApprovedMinutes, totalCompensationOre };
  });
}

/**
 * Öppnar en låst månad igen (till exempel om ett fel upptäcks). Kräver en anledning och loggas. Det frysta underlaget raderas
 * (det byggs om vid nästa låsning). Inget annat raderas: registreringar och korrigeringar finns kvar.
 */
export async function reopenPayrollMonth(db: PrismaClient, actor: Actor, input: { year: number; month: number; reason: string }): Promise<void> {
  if (!can(actor.role, "payroll:approve")) throw new ForbiddenError("Endast Admin får öppna en månad.");
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 5) throw new ValidationError("Ange en anledning (minst 5 tecken).");
  const report = await db.monthlyPayrollReport.findUnique({ where: { year_month: { year: input.year, month: input.month } } });
  if (!report || report.status !== "LOCKED") throw new ValidationError("Månaden är inte låst.");
  // Justeringar efter låsning kan aldrig tas bort. Öppnas månaden igen och rättas direkt skulle samma ändring räknas två gånger.
  const adjustments = await db.payrollAdjustment.count({ where: { reportId: report.id } });
  if (adjustments > 0) throw new ValidationError(`Månaden har ${adjustments} justering${adjustments === 1 ? "" : "ar"} efter låsning och kan inte öppnas igen. Gör i stället en ny justering åt andra hållet.`);
  await db.$transaction(async (tx) => {
    // Radlås: en justering som sparas samtidigt hinner antingen före (och stoppar öppningen) eller ser att månaden är öppen.
    if ((await lockMonthRow(tx, input.year, input.month, "update")).status !== "LOCKED") throw new ValidationError("Månaden är inte låst.");
    if ((await tx.payrollAdjustment.count({ where: { reportId: report.id } })) > 0) throw new ValidationError("Månaden har fått en justering under tiden och kan inte öppnas igen.");
    await tx.payrollReportLine.deleteMany({ where: { reportId: report.id } });
    await tx.monthlyPayrollReport.update({ where: { id: report.id }, data: { status: "DRAFT", lockedAt: null, lockedById: null, approvedAt: null, approvedById: null, totalApprovedMinutes: null, totalCompensationOre: null } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: "PAYROLL_MONTH_REOPENED",
      entityType: "MonthlyPayrollReport",
      entityId: report.id,
      before: { totalApprovedMinutes: report.totalApprovedMinutes, totalCompensationOre: report.totalCompensationOre === null ? null : Number(report.totalCompensationOre) },
      metadata: { year: input.year, month: input.month, reason },
    });
  });
}
