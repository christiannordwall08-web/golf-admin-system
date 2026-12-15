import { type HourShift, type HoursSummary, shiftMinutes, shiftPhase, summarizeShifts, summarizeWorked, type ShiftPhase } from "@/domain/hours";
import { can, type WorkCategory } from "@/domain/roles";
import { dateStringToDbDate, dbDateToString, monthBounds } from "@/domain/time";
import type { DbClient } from "@/server/db-client";
import { ForbiddenError } from "@/server/errors";
import { type Actor, assertCan, toHourShift, toRatePeriods } from "./mappers";

export type MyShift = {
  id: string;
  startsAt: Date;
  endsAt: Date;
  localDate: string;
  minutes: number;
  phase: ShiftPhase;
  workStatus: HourShift["workStatus"];
  approvalStatus: "PENDING" | "APPROVED" | "CHANGE_REQUESTED" | "APPROVED_AFTER_SWAP";
  note: string | null;
};

export type MyMonth = {
  employeeId: string;
  firstName: string;
  category: WorkCategory;
  /** Schemats timmar (kommande och kvar att jobba). */
  summary: HoursSummary;
  /** "Jobbat hittills": tidsregistreringen (godkänd, annars registrerad, efter rast och extra tid) när den finns, annars schemat för genomförda pass. */
  worked: { minutes: number; count: number };
  shifts: MyShift[];
  next: MyShift | null;
  /** Publicerade framtida pass som väntar på att jag bekräftar dem (alla månader). */
  pendingApprovals: number;
  /** Samma pass som en lista (högst 60), oavsett månad. */
  pendingShifts: MyShift[];
  /** Admins godkända tid i den visade månaden (bara mina egna registreringar). */
  approvedMinutes: number;
  /** Överslag på ersättningen för det jobbade (samma grund som `worked`). Bara om Admin slagit på visning för den anställde, annars null. */
  estimatedCompensationOre: number | null;
};

/**
 * Den inloggade anställdas egen månad. Datat avgränsas HÄR till anställningar som tillhör
 * inloggad användare (`userId` från sessionen), så ingen kan läsa en annan persons pass genom
 * att ändra ett id. Bara PUBLICERADE pass visas för personalen (utkast är bara för Admin).
 */
export async function getMyMonth(
  db: DbClient,
  actor: Actor,
  input: { userId: string; employeeId: string; year: number; month: number; now?: Date },
): Promise<MyMonth> {
  assertCan(actor, "shift:read:own");
  const now = input.now ?? new Date();
  const { start, end } = monthBounds(input.year, input.month);

  const employee = await db.employee.findFirst({
    where: { id: input.employeeId, userId: input.userId, status: "ACTIVE" },
    include: { payRates: true },
  });
  if (!employee) throw new ForbiddenError();

  const published = { publicationStatus: "PUBLISHED" as const };
  const select = { id: true, startsAt: true, endsAt: true, localDate: true, workStatus: true, approvalStatus: true, notes: true, openEnded: true };
  const pendingWhere = { assignedEmployeeId: employee.id, approvalStatus: "PENDING" as const, startsAt: { gt: now }, workStatus: { notIn: ["CANCELLED", "ABSENT"] as ("CANCELLED" | "ABSENT")[] }, ...published };
  const [rows, upcoming, pendingRows, approvedAgg] = await Promise.all([
    db.shift.findMany({
      where: { assignedEmployeeId: employee.id, startsAt: { gte: start, lt: end }, ...published },
      // Tidsregistreringen hör till samma anställning (WorkTimeEntry.employeeId följer den som fick timmarna).
      select: { ...select, workTimeEntry: { select: { employeeId: true, status: true, registeredMinutes: true, approvedMinutes: true, payRate: { select: { hourlyRateOre: true } } } } },
      orderBy: { startsAt: "asc" },
    }),
    db.shift.findMany({
      where: { assignedEmployeeId: employee.id, endsAt: { gt: now }, workStatus: { notIn: ["CANCELLED", "ABSENT"] }, ...published },
      select,
      orderBy: { startsAt: "asc" },
      take: 1,
    }),
    db.shift.findMany({ where: pendingWhere, select, orderBy: { startsAt: "asc" }, take: 60 }),
    // workDate är en DATUM-kolumn: jämför med datum, inte med månadsgränsens tidpunkter.
    db.workTimeEntry.aggregate({
      where: { employeeId: employee.id, status: { in: ["APPROVED", "CORRECTED"] }, workDate: { gte: dateStringToDbDate(`${input.year}-${String(input.month).padStart(2, "0")}-01`), lt: dateStringToDbDate(`${input.month === 12 ? input.year + 1 : input.year}-${String(input.month === 12 ? 1 : input.month + 1).padStart(2, "0")}-01`) } },
      _sum: { approvedMinutes: true },
    }),
  ]);

  const toMy = (row: (typeof upcoming)[number]): MyShift => {
    const h = toHourShift(row);
    return {
      id: row.id,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      localDate: dbDateToString(row.localDate),
      minutes: shiftMinutes(h),
      phase: shiftPhase(h, now),
      workStatus: row.workStatus,
      approvalStatus: row.approvalStatus,
      note: row.notes,
    };
  };
  const hourShifts = rows.map(toHourShift);
  const worked = summarizeWorked(
    rows.map((r) => {
      const e = r.workTimeEntry && r.workTimeEntry.employeeId === employee.id ? r.workTimeEntry : null;
      const approved = e !== null && e.approvedMinutes !== null && (e.status === "APPROVED" || e.status === "CORRECTED");
      return {
        ...toHourShift(r),
        entry: e
          ? { minutes: approved ? e.approvedMinutes! : e.registeredMinutes, approved, frozenHourlyRateOre: approved ? (e.payRate?.hourlyRateOre ?? null) : null, voided: e.status === "VOID" || e.status === "ABSENT" }
          : null,
      };
    }),
    toRatePeriods(employee.payRates),
    now,
  );
  // Personalen ser bara sin EGEN ersättning, och bara om Admin slagit på det.
  const earnings = employee.showEarningsToEmployee && can(actor.role, "worktime:read:own") ? worked.compensationOre : null;

  return {
    employeeId: employee.id,
    firstName: employee.firstName,
    category: employee.category,
    summary: summarizeShifts(hourShifts, now),
    worked: { minutes: worked.workedMinutes, count: worked.workedCount },
    shifts: rows.map(toMy),
    next: upcoming[0] ? toMy(upcoming[0]) : null,
    pendingApprovals: pendingRows.length,
    pendingShifts: pendingRows.map(toMy),
    approvedMinutes: approvedAgg._sum.approvedMinutes ?? 0,
    estimatedCompensationOre: earnings,
  };
}
