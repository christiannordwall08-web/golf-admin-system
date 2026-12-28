import type { WorkCategory } from "@/domain/roles";
import { stockholmDateOf, dateStringToDbDate, dayBounds, stockholmYearMonth } from "@/domain/time";
import type { DbClient } from "@/server/db-client";
import { type Actor, assertCan } from "./mappers";
import { type PersonnelTotals, getPersonnelOverview } from "./personnel";
import { type ScheduleShift, shiftSelect, toScheduleShift } from "./schedule";

export type AdminDashboard = {
  year: number;
  month: number;
  /** Anställda (utan administratörer) per grupp, samt antal administratörer. */
  employees: { total: number; golfshop: number; bollplockare: number; admins: number };
  /** Timmar och preliminär ersättning för månaden, enligt schema (ej godkänt). */
  monthTotals: PersonnelTotals;
  /** Godkända timmar i månaden (WorkTimeEntry). Godkänns under Godkänn tid & lön. */
  approvedMinutes: number;
  /** Publicerade pass som överlappar idag (utkast har personen inte sett och räknas inte). */
  today: ScheduleShift[];
  /** Kommande publicerade pass närmaste dagarna (efter nu). */
  upcoming: ScheduleShift[];
  actions: {
    /** Publicerade framtida pass som ännu inte godkänts av den anställde. */
    pendingApprovals: number;
    /** Framtida pass som fortfarande är utkast (ej publicerade). */
    draftShifts: number;
    /** Månad och grupp för det tidigaste framtida utkastet (dit länken "Öppna schemat" ska gå). null = inga utkast. */
    firstDraft: { year: number; month: number; category: WorkCategory } | null;
    /** Passbyten som väntar på Admins beslut (inte sådana som väntar på en kollegas svar). */
    openSwapRequests: number;
    /** Lediga pass som inte börjat, där någon anmält intresse och Admin ska välja person. */
    openShiftsToAssign: number;
  };
};

/** Adminöversikt. Allt är riktiga databassiffror; inget hittas på. */
export async function getAdminDashboard(db: DbClient, actor: Actor, now: Date = new Date()): Promise<AdminDashboard> {
  assertCan(actor, "employees:read:all", "payrates:read:all", "worktime:read:all", "schedule:read:all", "swap:read:all");
  const { year, month } = stockholmYearMonth(now);
  const day = dayBounds(stockholmDateOf(now));
  const active = { notIn: ["CANCELLED", "ABSENT"] as ("CANCELLED" | "ABSENT")[] };

  const [overview, approved, todayRows, upcomingRows, pendingApprovals, draftShifts, firstDraftRow, openSwapRequests, openShiftsToAssign] = await Promise.all([
    getPersonnelOverview(db, actor, { year, month, now }),
    db.workTimeEntry.aggregate({
      // workDate är en ren DATUM-kolumn: jämför med datum (månadsgränsen som tidpunkt är 22.00/23.00 UTC dagen före och drar in den 31:a).
      where: { status: { in: ["APPROVED", "CORRECTED"] }, workDate: { gte: dateStringToDbDate(`${year}-${String(month).padStart(2, "0")}-01`), lt: dateStringToDbDate(`${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, "0")}-01`) } },
      _sum: { approvedMinutes: true },
    }),
    db.shift.findMany({
      where: { startsAt: { lt: day.end }, endsAt: { gt: day.start }, workStatus: { not: "CANCELLED" }, publicationStatus: "PUBLISHED" },
      select: shiftSelect,
      orderBy: [{ startsAt: "asc" }, { assignedEmployee: { lastName: "asc" } }],
    }),
    db.shift.findMany({
      where: { startsAt: { gt: now }, workStatus: active, publicationStatus: "PUBLISHED" },
      select: shiftSelect,
      orderBy: { startsAt: "asc" },
      take: 8,
    }),
    db.shift.count({ where: { publicationStatus: "PUBLISHED", approvalStatus: "PENDING", endsAt: { gt: now }, workStatus: active } }),
    db.shift.count({ where: { publicationStatus: "DRAFT", endsAt: { gt: now }, workStatus: active } }),
    db.shift.findFirst({
      where: { publicationStatus: "DRAFT", endsAt: { gt: now }, workStatus: active },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      select: { category: true, schedule: { select: { year: true, month: true } } },
    }),
    // Samma urval som listan "Att besluta" på /admin/passbyten: bara det som väntar på Admin.
    db.shiftSwapRequest.count({ where: { status: "AWAITING_ADMIN" } }),
    db.openShift.count({ where: { status: "OPEN", startsAt: { gt: now }, claims: { some: { status: "PENDING" } } } }),
  ]);

  const { golfshop, bollplockare } = {
    golfshop: overview.totals.byCategory.GOLFSHOP.employees,
    bollplockare: overview.totals.byCategory.BOLLPLOCKARE.employees,
  };
  return {
    year,
    month,
    employees: { total: overview.totals.persons, golfshop, bollplockare, admins: overview.totals.admins },
    monthTotals: overview.totals,
    approvedMinutes: approved._sum.approvedMinutes ?? 0,
    today: todayRows.map((r) => toScheduleShift(r, now)),
    upcoming: upcomingRows.map((r) => toScheduleShift(r, now)),
    actions: {
      pendingApprovals,
      draftShifts,
      firstDraft: firstDraftRow ? { year: firstDraftRow.schedule.year, month: firstDraftRow.schedule.month, category: firstDraftRow.category } : null,
      openSwapRequests,
      openShiftsToAssign,
    },
  };
}

/**
 * Räknarna på flikarna Passbyten och Ledighet: det som väntar på Admin. Samma urval som listorna "Att besluta" på
 * /admin/passbyten och "Väntar på svar" på /admin/ledighet (ledighet som redan passerat räknas inte).
 */
export async function getAdminRequestCounts(db: DbClient, actor: Actor, now: Date = new Date()): Promise<{ swaps: number; timeOff: number }> {
  assertCan(actor, "swap:read:all", "timeoff:decide");
  const today = dateStringToDbDate(stockholmDateOf(now));
  const [swaps, timeOff] = await Promise.all([
    db.shiftSwapRequest.count({ where: { status: "AWAITING_ADMIN" } }),
    db.timeOffRequest.count({ where: { status: "PENDING", endDate: { gte: today } } }),
  ]);
  return { swaps, timeOff };
}
