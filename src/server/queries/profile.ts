import { type HourShift, type ShiftPhase, estimateCompensation, summarizeShifts, shiftMinutes, shiftPhase } from "@/domain/hours";
import { type YearSummary, summarizeEmployeeYear } from "@/domain/employee-year";
import { compensationOre } from "@/domain/money";
import { type RatePeriod, resolveRateForDate } from "@/domain/pay-rates";
import type { WorkCategory } from "@/domain/roles";
import { monthParam, shiftMonth } from "@/domain/calendar";
import { dateStringToDbDate, dbDateToString, monthBounds } from "@/domain/time";
import type { DbClient } from "@/server/db-client";
import { NotFoundError } from "@/server/errors";
import { type Actor, assertCan, toHourShift, toRatePeriods } from "./mappers";

export type ProfileShift = {
  id: string;
  startsAt: Date;
  endsAt: Date;
  localDate: string;
  minutes: number;
  phase: ShiftPhase;
  workStatus: HourShift["workStatus"];
  approvalStatus: "PENDING" | "APPROVED" | "CHANGE_REQUESTED" | "APPROVED_AFTER_SWAP";
  note: string | null;
  /** Pass utan fast sluttid (bollplockare): tiden är den registrerade (klocka in/ut), inte schemat. */
  openEnded: boolean;
  /** Registrerad eller godkänd tid för ett pass utan fast sluttid. Null om ingen incheckning finns. */
  workedMinutes: number | null;
  /** Timlön som gäller passets arbetsdag, och preliminär ersättning (bara för genomförda pass). */
  hourlyRateOre: number | null;
  estimatedCompensationOre: number | null;
};

export type EmployeeProfile = {
  employeeId: string;
  firstName: string;
  lastName: string;
  category: WorkCategory;
  status: "ACTIVE" | "INACTIVE";
  isAdmin: boolean;
  hourlyPaid: boolean;
  fixedSalary: boolean;
  email: string | null;
  /** Har personen en inloggning? (Då kan Admin skapa en ny personlig kod.) */
  hasAccount: boolean;
  /** Kontots id (för att veta om Admin tittar på sig själv). Null om inget konto. */
  userId: string | null;
  /// Har kontot tvåfaktor påslagen? (Admin kan nollställa den för någon som tappat telefon och koder.)
  twoFactorEnabled: boolean;
  /** Ingår personen i Admins schemaförslag? (Bara golfshopens juniorer.) */
  inScheduleSuggestions: boolean;
  /** Anställningsnummer i lönesystemet (för PAXml-exporten). Null om det inte är ifyllt. */
  payrollEmployeeNumber: string | null;
  /** Kontots åtkomstnivå. ADMIN = administratör. Null om inget konto. */
  accountRole: "ADMIN" | "GOLFSHOP" | "BOLLPLOCKARE" | null;
  /** Hur personen får lön: timlön, fast månadslön eller ingår inte i timlön. */
  pay: "HOURLY" | "FIXED" | "NONE";
  employmentEndDate: string | null;
  phone: string | null;
  /** Anhörig vid olycka (fylls i av personen själv). */
  emergencyContact: { name: string; phone: string } | null;
  employmentStartDate: string | null;
  /** Andra anställningar för samma person (t.ex. Bollplockare om detta är Golfshop). */
  otherEmploymentCategories: WorkCategory[];
  currentHourlyRateOre: number | null;
  rateHistory: RatePeriod[];
  month: { year: number; month: number };
  summary: ReturnType<typeof summarizeShifts>;
  estimatedCompensationOre: number;
  shiftsMissingRate: number;
  shifts: ProfileShift[];
};

/** Admins personalprofil för en anställd och en månad. */
export async function getEmployeeProfile(
  db: DbClient,
  actor: Actor,
  employeeId: string,
  input: { year: number; month: number; now?: Date },
): Promise<EmployeeProfile> {
  assertCan(actor, "employees:read:all", "payrates:read:all", "worktime:read:all");
  const now = input.now ?? new Date();
  const { start, end } = monthBounds(input.year, input.month);

  const employee = await db.employee.findUnique({
    where: { id: employeeId },
    include: { payRates: { orderBy: { validFrom: "asc" } }, user: { select: { role: true, totpEnabledAt: true, employees: { select: { id: true, category: true } } } } },
  });
  if (!employee) throw new NotFoundError("Den anställde finns inte.");

  const rows = await db.shift.findMany({
    where: { assignedEmployeeId: employeeId, startsAt: { gte: start, lt: end } },
    select: { id: true, startsAt: true, endsAt: true, localDate: true, workStatus: true, approvalStatus: true, notes: true, openEnded: true },
    orderBy: { startsAt: "asc" },
  });

  // Pass utan fast sluttid (bollplockare) har ingen schemalagd arbetstid: tiden är den registrerade, godkänd om admin godkänt den.
  const ym = { year: input.year, month: input.month };
  const entries = rows.some((r) => r.openEnded)
    ? await db.workTimeEntry.findMany({
        where: {
          employeeId,
          source: "GPS",
          registeredEndsAt: { not: null },
          workDate: { gte: dateStringToDbDate(`${monthParam(ym)}-01`), lt: dateStringToDbDate(`${monthParam(shiftMonth(ym, 1))}-01`) },
        },
        select: { workDate: true, registeredMinutes: true, approvedMinutes: true },
      })
    : [];
  const workedByDate = new Map<string, number>();
  for (const e of entries) {
    const d = dbDateToString(e.workDate);
    workedByDate.set(d, (workedByDate.get(d) ?? 0) + (e.approvedMinutes ?? e.registeredMinutes));
  }

  const rates = toRatePeriods(employee.payRates);
  const hourShifts = rows.map(toHourShift);
  const scheduled = estimateCompensation(hourShifts, rates, now);
  const summary = summarizeShifts(hourShifts, now);
  const shifts: ProfileShift[] = rows.map((row, i) => {
    const h = hourShifts[i];
    const phase = shiftPhase(h, now);
    const rate = resolveRateForDate(rates, h.localDate);
    const worked = row.openEnded ? (workedByDate.get(h.localDate) ?? null) : null;
    const minutes = row.openEnded ? (worked ?? 0) : shiftMinutes(h);
    return {
      id: row.id,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      localDate: dbDateToString(row.localDate),
      minutes,
      phase,
      workStatus: row.workStatus,
      approvalStatus: row.approvalStatus,
      note: row.notes,
      openEnded: row.openEnded,
      workedMinutes: worked,
      hourlyRateOre: rate?.hourlyRateOre ?? null,
      estimatedCompensationOre: rate && (row.openEnded ? worked !== null : phase === "COMPLETED") ? compensationOre(minutes, rate.hourlyRateOre) : null,
    };
  });
  // Registrerad tid läggs till de schemalagda minuterna (pass utan fast sluttid ger 0 schemalagda).
  const workedTotal = [...workedByDate.values()].reduce((n, m) => n + m, 0);
  const rateNowOre = resolveRateForDate(rates, dbDateToString(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))))?.hourlyRateOre ?? null;
  const workedComp = employee.hourlyPaid && rateNowOre !== null ? compensationOre(workedTotal, rateNowOre) : 0;

  const today = dbDateToString(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())));
  return {
    employeeId: employee.id,
    firstName: employee.firstName,
    lastName: employee.lastName,
    category: employee.category,
    status: employee.status,
    isAdmin: employee.user?.role === "ADMIN" && !employee.hourlyPaid,
    hourlyPaid: employee.hourlyPaid,
    fixedSalary: employee.fixedSalary,
    email: employee.email,
    hasAccount: employee.userId !== null,
    userId: employee.userId,
    twoFactorEnabled: employee.user?.totpEnabledAt != null,
    inScheduleSuggestions: employee.inScheduleSuggestions,
    payrollEmployeeNumber: employee.payrollEmployeeNumber,
    accountRole: employee.user?.role ?? null,
    pay: employee.hourlyPaid ? "HOURLY" : employee.fixedSalary ? "FIXED" : "NONE",
    employmentEndDate: employee.employmentEndDate ? dbDateToString(employee.employmentEndDate) : null,
    phone: employee.phone,
    emergencyContact: employee.emergencyContactName && employee.emergencyContactPhone ? { name: employee.emergencyContactName, phone: employee.emergencyContactPhone } : null,
    employmentStartDate: employee.employmentStartDate ? dbDateToString(employee.employmentStartDate) : null,
    otherEmploymentCategories: (employee.user?.employees ?? []).filter((e) => e.id !== employee.id).map((e) => e.category),
    currentHourlyRateOre: resolveRateForDate(rates, today)?.hourlyRateOre ?? null,
    rateHistory: rates,
    month: { year: input.year, month: input.month },
    summary: { ...summary, completedMinutes: summary.completedMinutes + workedTotal, totalMinutes: summary.totalMinutes + workedTotal, completedCount: summary.completedCount },
    estimatedCompensationOre: scheduled.compensationOre + workedComp,
    shiftsMissingRate: scheduled.shiftsMissingRate,
    shifts,
  };
}

/**
 * En anställds år (Admins personsida): pass, godkänd tid och godkänd ersättning, totalt och per månad.
 * Uträkningen är en ren funktion (`summarizeEmployeeYear`); här hämtas bara data.
 */
export async function getEmployeeYear(db: DbClient, actor: Actor, employeeId: string, input: { year: number; now?: Date }): Promise<YearSummary> {
  assertCan(actor, "employees:read:all", "payrates:read:all", "worktime:read:all");
  const now = input.now ?? new Date();
  const from = dateStringToDbDate(`${input.year}-01-01`);
  const to = dateStringToDbDate(`${input.year + 1}-01-01`);
  const [employee, shifts, entries] = await Promise.all([
    db.employee.findUnique({ where: { id: employeeId }, select: { payRates: { orderBy: { validFrom: "asc" } } } }),
    db.shift.findMany({ where: { assignedEmployeeId: employeeId, localDate: { gte: from, lt: to } }, select: { localDate: true, startsAt: true, workStatus: true } }),
    db.workTimeEntry.findMany({ where: { employeeId, workDate: { gte: from, lt: to } }, select: { workDate: true, approvedMinutes: true } }),
  ]);
  if (!employee) throw new NotFoundError("Den anställde finns inte.");
  return summarizeEmployeeYear({
    year: input.year,
    shifts: shifts.map((s) => ({ localDate: dbDateToString(s.localDate), startsAt: s.startsAt, workStatus: s.workStatus })),
    entries: entries.map((e) => ({ workDate: dbDateToString(e.workDate), approvedMinutes: e.approvedMinutes })),
    rates: toRatePeriods(employee.payRates),
    now,
  });
}
