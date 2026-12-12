import { compensationOre } from "@/domain/money";
import { resolveEntryRate, resolveRateForDate } from "@/domain/pay-rates";
import { can } from "@/domain/roles";
import { addDaysToDateString, dateStringToDbDate, dbDateToString, formatMonthYear, localToInstant, minutesBetween, stockholmDateOf } from "@/domain/time";
import { approveWorkEntry } from "@/modules/bollplockare/server/reports";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { fullName, toRatePeriods } from "@/server/queries/mappers";
import { unpaidBreakFor } from "@/domain/time-rules";
import { isMonthLocked } from "./month-lock";
import { notify } from "./notifications";
import type { Actor } from "./pay-rates";
import { applyDueEmploymentEnds } from "./employee-admin";
import { getTimeRules } from "./time-rules";

/**
 * Löneunderlag: Golfshops tid från schemat, massgodkännande och månadslåsning.
 *  - Golfshops arbetstid är schemat: varje avslutat, publicerat och ej inställt pass hos en anställd med timlön får en preliminär
 *    registrering (WorkTimeEntry, källa SCHEDULE) som Admin sedan godkänner eller korrigerar som all annan tid.
 *  - En låst månad kan inte ändras (godkännande och korrigering stoppas i reports.ts). Låsningen fryser underlaget i
 *    MonthlyPayrollReport/PayrollReportLine med namn, timlön och belopp som de var vid låsningen.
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
    where: {
      category: "GOLFSHOP",
      openEnded: false,
      publicationStatus: "PUBLISHED",
      cancelledAt: null,
      workStatus: { notIn: ["CANCELLED", "ABSENT"] },
      localDate: { gte: dateStringToDbDate(input.from), lte: dateStringToDbDate(input.to) },
      endsAt: { lte: now },
      workTimeEntry: null,
      assignedEmployee: { hourlyPaid: true },
    },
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
      await db.workTimeEntry.create({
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

let lastScheduledRun = 0;

/**
 * Golfshopens tid läggs in automatiskt när passet är slut. Den här körs när någon öppnar en sida där tiden syns (Admins tid och lön,
 * översikten, personalens Mina timmar) och är billig: högst en gång per minut, och bara de senaste 40 dagarna. I drift körs samma sak
 * av den schemalagda kontrollen (/api/internal/sweeps), så tiden kommer in även när ingen har öppnat något. Idempotent.
 */
export async function maybeRegisterScheduledTime(db: PrismaClient, now: Date = new Date()): Promise<void> {
  if (now.getTime() - lastScheduledRun < 60_000 && now.getTime() >= lastScheduledRun) return;
  lastScheduledRun = now.getTime();
  const today = stockholmDateOf(now);
  try {
    await registerScheduledTime(db, null, { from: addDaysToDateString(today, -41), to: addDaysToDateString(today, 1) }, now);
    await applyDueEmploymentEnds(db, now); // anställningar vars slutdatum passerat spärras
  } catch {
    lastScheduledRun = 0; // försök igen vid nästa sidvisning
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Pass som saknar tid
// ---------------------------------------------------------------------------------------------------------------------

export type ShiftWithoutTime = {
  shiftId: string;
  employeeId: string;
  employeeName: string;
  category: "GOLFSHOP" | "BOLLPLOCKARE";
  date: string;
  startsAt: Date;
  endsAt: Date;
};

/** Pass som har passerat men saknar tid, för personer med timlön: inget är incheckat/registrerat och Admin har inte sagt "jobbade inte". */
function missingTimeWhere(from: string, to: string, now: Date) {
  return {
    publicationStatus: "PUBLISHED" as const,
    cancelledAt: null,
    workStatus: { notIn: ["CANCELLED" as const, "ABSENT" as const] },
    localDate: { gte: dateStringToDbDate(from), lte: dateStringToDbDate(to) },
    endsAt: { lte: now },
    workTimeEntry: null,
    assignedEmployee: { hourlyPaid: true },
  };
}

/** Antal pass utan tid i intervallet (för "Att göra" och för låsningen). Detekteras via Shift, eftersom ett pass utan incheckning inte har någon registrering. */
export async function countShiftsWithoutTime(db: DbClient, input: { from: string; to: string }, now: Date = new Date()): Promise<number> {
  return db.shift.count({ where: missingTimeWhere(input.from, input.to, now) });
}

export async function listShiftsWithoutTime(db: DbClient, actor: Actor, input: { from: string; to: string }, now: Date = new Date()): Promise<ShiftWithoutTime[]> {
  if (!can(actor.role, "worktime:read:all")) throw new ForbiddenError("Endast Admin ser pass som saknar tid.");
  const rows = await db.shift.findMany({
    where: missingTimeWhere(input.from, input.to, now),
    select: { id: true, category: true, localDate: true, startsAt: true, endsAt: true, assignedEmployee: { select: { id: true, firstName: true, lastName: true } } },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
  });
  return rows.map((r) => ({ shiftId: r.id, employeeId: r.assignedEmployee.id, employeeName: fullName(r.assignedEmployee), category: r.category, date: dbDateToString(r.localDate), startsAt: r.startsAt, endsAt: r.endsAt }));
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_MANUAL_MINUTES = 16 * 60;

/**
 * Admin bestämmer vad som gäller för ett pass som saknar tid: antingen anger start och slut och godkänner ("Godkänn"), eller markerar
 * att personen inte jobbade (passet blir frånvaro och ger ingen tid). Inlagd tid får källa ADMIN_MANUAL och godkänns i samma steg av den Admin som lägger in den; det loggas med vem och när. Bara i en öppen månad. Ingen automatisk betalning eller avdrag uppstår av detta.
 */
export async function resolveShiftWithoutTime(
  db: PrismaClient,
  actor: Actor,
  input: { shiftId: string; didNotWork: boolean; startTime?: string; endTime?: string; now?: Date },
): Promise<{ result: "ADDED" | "NOT_WORKED"; minutes: number }> {
  if (!can(actor.role, "worktime:approve")) throw new ForbiddenError("Endast Admin får lägga till tid.");
  const now = input.now ?? new Date();
  const shift = await db.shift.findUnique({ where: { id: input.shiftId }, include: { workTimeEntry: { select: { id: true } }, assignedEmployee: { select: { id: true, hourlyPaid: true, payRates: true } } } });
  if (!shift) throw new NotFoundError("Passet finns inte.");
  const date = dbDateToString(shift.localDate);
  if (await isMonthLocked(db, Number(date.slice(0, 4)), Number(date.slice(5, 7)))) throw new ConflictError("Månaden är låst. Ändringar görs som en justering i den låsta rapporten.");
  if (shift.workTimeEntry) throw new ConflictError("Passet har redan en tid. Ladda om sidan.");
  if (shift.publicationStatus !== "PUBLISHED" || shift.cancelledAt || shift.workStatus === "CANCELLED") throw new ValidationError("Passet är inte publicerat eller är inställt.");
  if (shift.workStatus === "ABSENT") throw new ConflictError("Passet är redan markerat som ej arbetat.");
  if (shift.endsAt > now) throw new ValidationError("Passet är inte slut än.");

  if (input.didNotWork) {
    await db.$transaction(async (tx) => {
      const { count } = await tx.shift.updateMany({ where: { id: shift.id, workTimeEntry: null, workStatus: { notIn: ["ABSENT", "CANCELLED"] } }, data: { workStatus: "ABSENT" } });
      if (count === 0) throw new ConflictError("Passet ändrades just nu. Ladda om sidan.");
      await writeAudit(tx, { actorId: actor.id, action: "SHIFT_MARKED_NOT_WORKED", entityType: "Shift", entityId: shift.id, before: { workStatus: shift.workStatus }, after: { workStatus: "ABSENT" }, metadata: { date, employeeId: shift.assignedEmployeeId } });
    });
    return { result: "NOT_WORKED", minutes: 0 };
  }

  if (!shift.assignedEmployee.hourlyPaid) throw new ValidationError("Personen har inte timlön, så ingen tid läggs in.");
  const startTime = input.startTime?.trim() ?? "";
  const endTime = input.endTime?.trim() ?? "";
  if (!HHMM.test(startTime) || !HHMM.test(endTime)) throw new ValidationError("Ange start och slut som klockslag, till exempel 09:00 och 15:30.");
  const startedAt = localToInstant(date, startTime);
  let endedAt = localToInstant(date, endTime);
  if (endedAt <= startedAt) endedAt = localToInstant(addDaysToDateString(date, 1), endTime); // pass över midnatt
  const minutes = minutesBetween(startedAt, endedAt);
  if (minutes < 1) throw new ValidationError("Slut måste vara efter start.");
  if (minutes > MAX_MANUAL_MINUTES) throw new ValidationError("Ett pass får vara högst 16 timmar.");
  if (endedAt > now) throw new ValidationError("Sluttiden kan inte ligga i framtiden.");

  const rate = shift.assignedEmployee.hourlyPaid ? resolveRateForDate(toRatePeriods(shift.assignedEmployee.payRates), date) : null;
  await db.$transaction(async (tx) => {
    try {
      const entry = await tx.workTimeEntry.create({
        data: {
          shiftId: shift.id,
          employeeId: shift.assignedEmployeeId,
          workDate: shift.localDate,
          category: shift.category,
          source: "ADMIN_MANUAL",
          // Admin som lägger in tiden godkänner den i samma steg (en knapp, "Godkänn"). Det loggas med vem och när.
          status: "APPROVED",
          approvedMinutes: minutes,
          approvedAt: now,
          approvedById: actor.id,
          payRateId: rate?.id ?? null,
          scheduledStartsAt: shift.startsAt,
          scheduledEndsAt: shift.endsAt,
          scheduledMinutes: minutesBetween(shift.startsAt, shift.endsAt),
          registeredStartsAt: startedAt,
          registeredEndsAt: endedAt,
          registeredMinutes: minutes,
        },
      });
      await writeAudit(tx, {
        actorId: actor.id,
        action: "WORKTIME_ADDED_BY_ADMIN",
        entityType: "WorkTimeEntry",
        entityId: entry.id,
        after: { source: "ADMIN_MANUAL", status: "APPROVED", approvedMinutes: minutes, registeredMinutes: minutes, startedAt: startedAt.toISOString(), endedAt: endedAt.toISOString() },
        metadata: { date, shiftId: shift.id, employeeId: shift.assignedEmployeeId },
      });
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") throw new ConflictError("Passet har redan en tid. Ladda om sidan.");
      throw e;
    }
  });
  return { result: "ADDED", minutes };
}

/**
 * Avslutade månader (de tre senaste) som har tid men inte är låsta, till "Att göra" på översikten.
 * `toApprove` = tider som väntar på godkännande, `missingTime` = pass utan tid. En månad utan någon tid alls tas inte med.
 */
export async function getMonthsToClose(db: DbClient, now: Date = new Date()): Promise<{ year: number; month: number; toApprove: number; missingTime: number }[]> {
  const today = stockholmDateOf(now);
  let year = Number(today.slice(0, 4));
  let month = Number(today.slice(5, 7));
  const out: { year: number; month: number; toApprove: number; missingTime: number }[] = [];
  for (let i = 0; i < 3; i++) {
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
    if (await isMonthLocked(db, year, month)) continue;
    const { first, last } = payrollMonthRange(year, month);
    const range = { workDate: { gte: dateStringToDbDate(first), lte: dateStringToDbDate(last) } };
    const [entries, toApprove, missingTime] = await Promise.all([
      db.workTimeEntry.count({ where: range }),
      db.workTimeEntry.count({ where: { ...range, status: "PRELIMINARY" } }),
      countShiftsWithoutTime(db, { from: first, to: last }, now),
    ]);
    if (entries === 0 && missingTime === 0) continue;
    out.push({ year, month, toApprove, missingTime });
  }
  return out;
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
 * Låser en avslutad månad och fryser löneunderlaget. Kräver att alla registreringar är godkända eller korrigerade (inga
 * pågående eller preliminära) och att alla med timlön har en timlön för dagen. Annars listas vad som hindrar.
 */
export async function lockPayrollMonth(db: PrismaClient, actor: Actor, input: { year: number; month: number }, now: Date = new Date()): Promise<{ lines: number; totalApprovedMinutes: number; totalCompensationOre: number }> {
  if (!can(actor.role, "payroll:approve")) throw new ForbiddenError("Endast Admin får låsa en månad.");
  const { year, month } = input;
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) throw new ValidationError("Ogiltig månad.");
  const { first, last, nextFirst } = payrollMonthRange(year, month);
  if (now < localToInstant(nextFirst, "00:00")) throw new ValidationError("Månaden är inte slut än och kan inte låsas.");
  if (await isMonthLocked(db, year, month)) throw new ConflictError("Månaden är redan låst.");

  const missingTime = await countShiftsWithoutTime(db, { from: first, to: last }, now);
  if (missingTime > 0) throw new ValidationError(`Månaden kan inte låsas: ${missingTime} pass saknar tid. Godkänn en tid för passet eller markera att personen inte jobbade.`);

  const entries = await db.workTimeEntry.findMany({
    where: { workDate: { gte: dateStringToDbDate(first), lte: dateStringToDbDate(last) } },
    include: { employee: { include: { payRates: true } }, shift: { select: { originalEmployee: { select: { firstName: true, lastName: true } }, originalEmployeeId: true } } },
    orderBy: [{ workDate: "asc" }, { scheduledStartsAt: "asc" }],
  });

  const open = entries.filter((e) => e.registeredEndsAt === null).length;
  const preliminary = entries.filter((e) => e.registeredEndsAt !== null && e.status === "PRELIMINARY").length;
  const problems: string[] = [];
  if (open > 0) problems.push(`${open} pågående`);
  if (preliminary > 0) problems.push(`${preliminary} ej godkända`);
  if (problems.length) throw new ValidationError(`Månaden kan inte låsas: ${problems.join(" och ")} registrering${open + preliminary === 1 ? "" : "ar"}. Godkänn eller korrigera dem först.`);

  const approved = entries.filter((e) => (e.status === "APPROVED" || e.status === "CORRECTED") && e.approvedMinutes !== null);
  const missingRate = new Set<string>();
  const lines = approved.flatMap((e) => {
    if (!e.employee.hourlyPaid) return []; // fast lön eller ingår inte i timlön: ingen ersättningsrad
    const rate = resolveEntryRate(toRatePeriods(e.employee.payRates), dbDateToString(e.workDate), e.payRateId);
    if (!rate) {
      missingRate.add(fullName(e.employee));
      return [];
    }
    const originalName = e.shift.originalEmployeeId !== e.employeeId ? fullName(e.shift.originalEmployee) : null;
    return [{ e, rate, comp: compensationOre(e.approvedMinutes!, rate.hourlyRateOre), originalName }];
  });
  if (missingRate.size > 0) throw new ValidationError(`Månaden kan inte låsas: timlön saknas för ${[...missingRate].sort().join(", ")}.`);

  const totalApprovedMinutes = approved.reduce((n, e) => n + (e.approvedMinutes ?? 0), 0);
  const totalCompensationOre = lines.reduce((n, l) => n + l.comp, 0);

  await db.$transaction(async (tx) => {
    const report = await tx.monthlyPayrollReport.upsert({
      where: { year_month: { year, month } },
      create: { year, month, status: "LOCKED", totalApprovedMinutes, totalCompensationOre: BigInt(totalCompensationOre), approvedAt: now, approvedById: actor.id, lockedAt: now, lockedById: actor.id },
      update: { status: "LOCKED", totalApprovedMinutes, totalCompensationOre: BigInt(totalCompensationOre), approvedAt: now, approvedById: actor.id, lockedAt: now, lockedById: actor.id },
    });
    await tx.payrollReportLine.deleteMany({ where: { reportId: report.id } });
    for (const l of lines) {
      await tx.payrollReportLine.create({
        data: {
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
        },
      });
    }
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
        body: `Godkänd tid: ${Math.floor(p.minutes / 60)} h ${p.minutes % 60} min. Admin har låst månaden.`,
        linkPath: `/${p.category === "BOLLPLOCKARE" ? "bollplockare" : "golfshop"}/timmar?m=${year}-${String(month).padStart(2, "0")}`,
        entityType: "MonthlyPayrollReport",
        entityId: report.id,
        at: now,
      });
    }
  });
  return { lines: lines.length, totalApprovedMinutes, totalCompensationOre };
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
