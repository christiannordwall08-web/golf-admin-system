import { can } from "@/domain/roles";
import { addDaysToDateString, dateStringToDbDate, dbDateToString, stockholmDateOf, stockholmYearMonth } from "@/domain/time";
import type { DbClient } from "@/server/db-client";
import { ForbiddenError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import type { Actor } from "@/server/services/pay-rates";
import { type WorkState, deriveWorkState } from "../domain/worktime";
import { summarizeByEmployee, listWorkEntries } from "./reports";
import { type BollplockareSettingsData, getRangeDay, getSettings } from "./settings";

/**
 * Admins översikt över bollplockarna: vem ska arbeta, vem är incheckad (och sedan när), vem har checkat ut och vilka pass som
 * kräver granskning. Inget om position: närvaron styrs av QR-koden på skylten och en vittneskontroll.
 */
export type LivePerson = {
  employeeId: string;
  name: string;
  shiftId: string;
  date: string;
  closeTime: string | null;
  earliestCheckIn: Date | null;
  approvalStatus: "PENDING" | "APPROVED" | "CHANGE_REQUESTED" | "APPROVED_AFTER_SWAP";
  published: boolean;
  state: WorkState;
  entryId: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  /** Tid sedan incheckning (bara för ett pågående pass). */
  workedSeconds: number | null;
  /** Incheckad längre än påminnelsetiden: har kanske glömt att checka ut. */
  overdue: boolean;
  autoCloseAt: Date | null;
  registeredMinutes: number | null;
  needsReview: boolean;
  reviewReasons: string[];
  /** Vittneskontroll: "OK", "MISSING" eller null (ingen har kontrollerat än). */
  witnessStatus: "OK" | "MISSING" | null;
  hasPhoto: boolean;
};

export type BollplockareLive = {
  now: Date;
  settings: BollplockareSettingsData;
  today: string;
  people: LivePerson[];
  upcoming: { shiftId: string; date: string; name: string; approvalStatus: string; published: boolean; closeTime: string | null }[];
  month: { year: number; month: number; totals: ReturnType<typeof summarizeByEmployee> };
};

export async function getBollplockareLive(db: DbClient, actor: Actor, now = new Date()): Promise<BollplockareLive> {
  if (!can(actor.role, "worktime:read:all")) throw new ForbiddenError();
  const settings = await getSettings(db);
  const today = stockholmDateOf(now);
  const yesterday = addDaysToDateString(today, -1);

  const shifts = await db.shift.findMany({
    where: { openEnded: true, workStatus: { not: "CANCELLED" }, localDate: { in: [yesterday, today].map(dateStringToDbDate) } },
    include: {
      assignedEmployee: { select: { firstName: true, lastName: true } },
      workTimeEntry: { include: { bollplockareSession: { include: { pauses: true } } } },
    },
    orderBy: { startsAt: "asc" },
  });

  const people: LivePerson[] = [];
  for (const s of shifts) {
    const date = dbDateToString(s.localDate);
    const entry = s.workTimeEntry;
    const session = entry?.bollplockareSession ?? null;
    const open = Boolean(entry && !entry.registeredEndsAt);
    // Gårdagens pass visas bara om det fortfarande pågår.
    if (date === yesterday && !open) continue;
    const day = await getRangeDay(db, date, settings);
    const openPause = session?.pauses.find((p) => !p.endedAt && !p.voidedAt) ?? null; // bara äldre pass kan ha pauser
    people.push({
      employeeId: s.assignedEmployeeId,
      name: fullName(s.assignedEmployee),
      shiftId: s.id,
      date,
      closeTime: day.closeTime,
      earliestCheckIn: day.earliestCheckIn,
      approvalStatus: s.approvalStatus,
      published: s.publicationStatus === "PUBLISHED",
      state: deriveWorkState({
        now,
        cancelled: false,
        earliestCheckIn: day.earliestCheckIn,
        entry: entry ? { endedAt: entry.registeredEndsAt, openPause: Boolean(openPause), status: entry.status, needsReview: Boolean(session?.needsReview) } : null,
      }),
      entryId: entry?.id ?? null,
      startedAt: entry?.registeredStartsAt ?? null,
      endedAt: entry?.registeredEndsAt ?? null,
      workedSeconds: open && entry?.registeredStartsAt ? Math.max(0, (now.getTime() - entry.registeredStartsAt.getTime()) / 1000) : null,
      overdue: Boolean(open && entry?.registeredStartsAt && now.getTime() - entry.registeredStartsAt.getTime() >= settings.clockOutReminderMinutes * 60_000),
      autoCloseAt: open && entry?.registeredStartsAt ? new Date(entry.registeredStartsAt.getTime() + settings.maxShiftMinutes * 60_000) : null,
      registeredMinutes: entry?.registeredEndsAt ? entry.registeredMinutes : null,
      needsReview: Boolean(session?.needsReview) && !open,
      reviewReasons: session?.reviewReasons ?? [],
      witnessStatus: session?.witnessStatus === "OK" || session?.witnessStatus === "MISSING" ? session.witnessStatus : null,
      hasPhoto: Boolean(session?.photoKey) && !session?.photoDeletedAt,
    });
  }

  const upcomingRows = await db.shift.findMany({
    where: { openEnded: true, workStatus: { not: "CANCELLED" }, localDate: { gt: dateStringToDbDate(today), lte: dateStringToDbDate(addDaysToDateString(today, 14)) } },
    include: { assignedEmployee: { select: { firstName: true, lastName: true } } },
    orderBy: [{ localDate: "asc" }, { startsAt: "asc" }],
  });
  const upcoming = await Promise.all(
    upcomingRows.map(async (s) => ({
      shiftId: s.id,
      date: dbDateToString(s.localDate),
      name: fullName(s.assignedEmployee),
      approvalStatus: s.approvalStatus,
      published: s.publicationStatus === "PUBLISHED",
      closeTime: (await getRangeDay(db, dbDateToString(s.localDate), settings)).closeTime,
    })),
  );

  const ym = stockholmYearMonth(now);
  const first = `${ym.year}-${String(ym.month).padStart(2, "0")}-01`;
  const last = addDaysToDateString(`${ym.month === 12 ? ym.year + 1 : ym.year}-${String(ym.month === 12 ? 1 : ym.month + 1).padStart(2, "0")}-01`, -1);
  const totals = summarizeByEmployee(await listWorkEntries(db, actor, { from: first, to: last, category: "BOLLPLOCKARE" }));

  return {
    now,
    settings,
    today,
    people,
    upcoming,
    month: { ...ym, totals },
  };
}
