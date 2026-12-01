import { type ShiftPhase, shiftMinutes, shiftPhase } from "@/domain/hours";
import type { WorkCategory } from "@/domain/roles";
import { dbDateToString, monthBounds } from "@/domain/time";
import type { DbClient } from "@/server/db-client";
import { ForbiddenError } from "@/server/errors";
import { type Actor, assertCan, fullName, toHourShift } from "./mappers";

/**
 * Kollegors schema ("Vem jobbar"): alla PUBLICERADE pass i min egen arbetsgrupp för en månad, med namn och tid.
 * Bara det personalen ändå behöver veta för att kunna byta pass och planera. Aldrig timlön, godkänd tid, bekräftelsestatus eller
 * något om andra grupper. Man ser bara den grupp man själv är anställd i.
 */
export type TeamShift = {
  id: string;
  localDate: string;
  startsAt: Date;
  endsAt: Date;
  minutes: number;
  openEnded: boolean;
  phase: ShiftPhase;
  employeeId: string;
  employeeName: string;
  mine: boolean;
  note: string | null;
};

export async function getTeamMonth(
  db: DbClient,
  actor: Actor,
  input: { userId: string; category: WorkCategory; year: number; month: number; now?: Date },
): Promise<TeamShift[]> {
  assertCan(actor, "shift:read:team");
  const me = await db.employee.findFirst({ where: { userId: input.userId, category: input.category, status: "ACTIVE" }, select: { id: true } });
  if (!me) throw new ForbiddenError("Du har ingen aktiv anställning i den här gruppen.");
  const now = input.now ?? new Date();
  const { start, end } = monthBounds(input.year, input.month);
  const rows = await db.shift.findMany({
    where: { category: input.category, publicationStatus: "PUBLISHED", workStatus: { not: "CANCELLED" }, startsAt: { gte: start, lt: end }, assignedEmployee: { status: "ACTIVE" } },
    select: {
      id: true, startsAt: true, endsAt: true, localDate: true, workStatus: true, openEnded: true, notes: true,
      assignedEmployee: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: [{ startsAt: "asc" }, { assignedEmployee: { lastName: "asc" } }],
  });
  return rows.map((r) => {
    const h = toHourShift(r);
    return {
      id: r.id,
      localDate: dbDateToString(r.localDate),
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      minutes: shiftMinutes(h),
      openEnded: r.openEnded,
      phase: shiftPhase(h, now),
      employeeId: r.assignedEmployee.id,
      employeeName: fullName(r.assignedEmployee),
      mine: r.assignedEmployee.id === me.id,
      note: r.notes,
    };
  });
}
