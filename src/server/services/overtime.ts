import { type WorkCategory, can } from "@/domain/roles";
import { dbDateToString, formatDateShort, localToInstant } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import { anyDateInLockedMonth, isMonthLocked } from "./month-lock";
import { adminUserIds, notify } from "./notifications";
import type { Actor } from "./pay-rates";
import { registerScheduledTime } from "./payroll";
import { createAdjustmentTx } from "./payroll-adjustments";
import { assertMonthOpenTx, lockMonthRow } from "./payroll-lock";

/**
 * Extra tid (övertid). Personen rapporterar att hen jobbat längre än passet, Admin godkänner eller nekar. Först vid godkännande läggs
 * tiden till i tidsregistreringen (och i godkänd tid om passet redan var godkänt), med en rad i korrigeringshistoriken.
 * Det är löneunderlag, ingen utbetalning, och ingen extra ersättning utöver ordinarie timlön räknas ut här.
 */
export const OVERTIME_STATUS_LABEL = { PENDING: "Väntar på svar", APPROVED: "Godkänd", DENIED: "Nekad", CANCELLED: "Avbruten" } as const;
export const MAX_OVERTIME_MINUTES = 480;
export const MIN_OVERTIME_MINUTES = 5;
/** Hur länge efter passet man kan rapportera extra tid. */
export const OVERTIME_WINDOW_DAYS = 31;

export type OvertimeRow = {
  id: string;
  employeeId: string;
  employeeName: string;
  category: WorkCategory;
  workDate: string;
  shiftLabel: string;
  minutes: number;
  note: string | null;
  status: keyof typeof OVERTIME_STATUS_LABEL;
  decidedBy: string | null;
  decisionComment: string | null;
  createdAt: Date;
};

const include = {
  employee: { select: { firstName: true, lastName: true, category: true } },
  shift: { select: { startsAt: true, endsAt: true, openEnded: true } },
  decidedBy: { select: { name: true } },
} as const;

type Rec = {
  id: string; employeeId: string; workDate: Date; minutes: number; note: string | null; status: keyof typeof OVERTIME_STATUS_LABEL; decisionComment: string | null; createdAt: Date;
  employee: { firstName: string; lastName: string; category: WorkCategory };
  shift: { startsAt: Date; endsAt: Date; openEnded: boolean };
  decidedBy: { name: string | null } | null;
};

const timeOf = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", hour: "2-digit", minute: "2-digit" }).format(d).replace(":", ".");

function toRow(r: Rec): OvertimeRow {
  const date = dbDateToString(r.workDate);
  return {
    id: r.id,
    employeeId: r.employeeId,
    employeeName: fullName(r.employee),
    category: r.employee.category,
    workDate: date,
    shiftLabel: `${formatDateShort(localToInstant(date, "12:00"))}${r.shift.openEnded ? "" : ` ${timeOf(r.shift.startsAt)}–${timeOf(r.shift.endsAt)}`}`,
    minutes: r.minutes,
    note: r.note,
    status: r.status,
    decidedBy: r.decidedBy?.name ?? null,
    decisionComment: r.decisionComment,
    createdAt: r.createdAt,
  };
}

async function myEmployee(db: DbClient, actor: Actor, category: WorkCategory) {
  if (!can(actor.role, "overtime:request")) throw new ForbiddenError();
  const e = await db.employee.findFirst({ where: { userId: actor.id, category, status: "ACTIVE" }, select: { id: true, firstName: true, lastName: true } });
  if (!e) throw new ForbiddenError("Du har ingen aktiv anställning i den här gruppen.");
  return e;
}

/** Passen personen kan rapportera extra tid för: avslutade, egna, senaste månaden, utan väntande rapport. */
export async function listReportableShifts(db: DbClient, actor: Actor, category: WorkCategory, now: Date = new Date()): Promise<{ id: string; label: string }[]> {
  const me = await myEmployee(db, actor, category);
  const from = new Date(now.getTime() - OVERTIME_WINDOW_DAYS * 86_400_000);
  const shifts = await db.shift.findMany({
    where: {
      assignedEmployeeId: me.id,
      category,
      workStatus: { notIn: ["CANCELLED", "ABSENT"] },
      publicationStatus: "PUBLISHED",
      startsAt: { gte: from, lt: now },
      overtimeRequests: { none: { status: "PENDING" } },
      OR: [{ openEnded: false, endsAt: { lte: now } }, { openEnded: true, workTimeEntry: { registeredEndsAt: { not: null } } }],
    },
    select: { id: true, startsAt: true, endsAt: true, openEnded: true, localDate: true },
    orderBy: { startsAt: "desc" },
    take: 40,
  });
  return shifts.map((s) => ({ id: s.id, label: `${formatDateShort(localToInstant(dbDateToString(s.localDate), "12:00"))}${s.openEnded ? "" : ` ${timeOf(s.startsAt)}–${timeOf(s.endsAt)}`}` }));
}

export async function createOvertimeRequest(
  db: PrismaClient,
  actor: Actor,
  input: { category: WorkCategory; shiftId: string; minutes: number; note: string },
  now: Date = new Date(),
): Promise<OvertimeRow> {
  const me = await myEmployee(db, actor, input.category);
  const shift = await db.shift.findUnique({
    where: { id: input.shiftId },
    select: { id: true, assignedEmployeeId: true, category: true, workStatus: true, localDate: true, startsAt: true, endsAt: true, openEnded: true, workTimeEntry: { select: { registeredEndsAt: true } } },
  });
  // Samma svar oavsett om passet finns eller tillhör någon annan.
  if (!shift || shift.assignedEmployeeId !== me.id || shift.category !== input.category) throw new NotFoundError("Passet finns inte.");
  if (shift.workStatus === "CANCELLED" || shift.workStatus === "ABSENT") throw new ValidationError("Passet är inställt.");
  const ended = shift.openEnded ? !!shift.workTimeEntry?.registeredEndsAt : shift.endsAt <= now;
  if (!ended) throw new ValidationError("Passet är inte slut än. Rapportera extra tid när du är klar.");
  if (now.getTime() - shift.startsAt.getTime() > OVERTIME_WINDOW_DAYS * 86_400_000) throw new ValidationError(`Du kan bara rapportera extra tid inom ${OVERTIME_WINDOW_DAYS} dagar. Prata med Admin.`);
  const minutes = input.minutes;
  if (!Number.isInteger(minutes) || minutes < MIN_OVERTIME_MINUTES || minutes > MAX_OVERTIME_MINUTES) throw new ValidationError(`Ange extra tid i minuter, mellan ${MIN_OVERTIME_MINUTES} och ${MAX_OVERTIME_MINUTES}.`);
  const note = input.note.trim();
  if (note.length < 3) throw new ValidationError("Skriv kort varför du jobbade längre.");
  if (note.length > 300) throw new ValidationError("Förklaringen får vara högst 300 tecken.");
  const date = dbDateToString(shift.localDate);
  if (await anyDateInLockedMonth(db, [date])) throw new ValidationError("Månaden är låst. Be Admin göra en justering.");

  try {
    const r = await db.$transaction(async (tx) => {
      const created = await tx.overtimeRequest.create({ data: { employeeId: me.id, shiftId: shift.id, workDate: shift.localDate, minutes, note }, include });
      await writeAudit(tx, { actorId: actor.id, action: "OVERTIME_REQUESTED", entityType: "OvertimeRequest", entityId: created.id, after: { shiftId: shift.id, minutes } });
      await notify(tx, {
        userIds: await adminUserIds(tx),
        type: "OVERTIME_REQUESTED",
        title: `${fullName(me)} rapporterar ${minutes} min extra tid`,
        body: `${formatDateShort(localToInstant(date, "12:00"))}. ${note}`,
        linkPath: "/admin/rapporter?extra=1",
        entityType: "OvertimeRequest",
        entityId: created.id,
        at: now,
      });
      return created;
    });
    return toRow(r as unknown as Rec);
  } catch (e) {
    if (/one_pending_per_shift|23505/.test(e instanceof Error ? e.message : String(e))) throw new ConflictError("Du har redan en rapport som väntar på svar för det här passet.");
    throw e;
  }
}

export async function cancelOvertimeRequest(db: PrismaClient, actor: Actor, id: string, now: Date = new Date()): Promise<void> {
  if (!can(actor.role, "overtime:request")) throw new ForbiddenError();
  const r = await db.overtimeRequest.findUnique({ where: { id }, include: { employee: { select: { userId: true } } } });
  if (!r || r.employee.userId !== actor.id) throw new NotFoundError("Rapporten finns inte.");
  if (r.status !== "PENDING") throw new ValidationError("Rapporten är redan avgjord.");
  await db.$transaction(async (tx) => {
    const { count } = await tx.overtimeRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: "CANCELLED" } });
    if (count === 0) throw new ValidationError("Rapporten är redan avgjord.");
    await writeAudit(tx, { actorId: actor.id, action: "OVERTIME_CANCELLED", entityType: "OvertimeRequest", entityId: id, metadata: { at: now.toISOString() } });
  });
}

/**
 * Admin godkänner eller nekar. Godkänd extra tid läggs till i registrerad tid (och i godkänd tid om passet redan var godkänt, då som
 * "Korrigerad" med en rad i historiken). Ett nej kräver en kort anledning.
 * Låst månad (rapporten låstes innan den besvarades): ett nej går som vanligt; ett ja ändrar inte registreringen utan blir en
 * justering i den låsta rapporten (samma som Admin kan göra för hand), så att personen ändå får tiden. Returnerar om det blev en justering.
 */
export async function decideOvertimeRequest(
  db: PrismaClient,
  actor: Actor,
  id: string,
  input: { approve: boolean; comment?: string },
  now: Date = new Date(),
): Promise<{ asAdjustment: boolean }> {
  if (!can(actor.role, "overtime:decide")) throw new ForbiddenError("Endast Admin får svara på extra tid.");
  const comment = input.comment?.trim() || null;
  if (!input.approve && (!comment || comment.length < 3)) throw new ValidationError("Skriv en kort anledning när du nekar.");
  const r = await db.overtimeRequest.findUnique({ where: { id }, include: { employee: { select: { userId: true, category: true, firstName: true, lastName: true } }, shift: { select: { id: true, localDate: true } } } });
  if (!r) throw new NotFoundError("Rapporten finns inte.");
  if (r.status !== "PENDING") throw new ValidationError("Rapporten är redan avgjord eller avbruten.");
  const date = dbDateToString(r.workDate);
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const locked = await isMonthLocked(db, year, month);
  if (locked) return decideInLockedMonth(db, actor, { id, approve: input.approve, comment, date, year, month, minutes: r.minutes, note: r.note, employeeId: r.employeeId, shiftId: r.shiftId, userId: r.employee.userId, category: r.employee.category }, now);

  let entry = null as Awaited<ReturnType<typeof db.workTimeEntry.findUnique>>;
  if (input.approve) {
    entry = await db.workTimeEntry.findUnique({ where: { shiftId: r.shiftId } });
    if (!entry && r.employee.category === "GOLFSHOP") {
      await registerScheduledTime(db, null, { from: date, to: date }, now);
      entry = await db.workTimeEntry.findUnique({ where: { shiftId: r.shiftId } });
    }
    if (!entry) throw new ValidationError("Passet har ingen tidsregistrering. Kontrollera att personen har timlön och att passet är avslutat.");
    if (!entry.registeredEndsAt) throw new ValidationError("Passet är inte avslutat än.");
  }

  await db.$transaction(async (tx) => {
    const { count } = await tx.overtimeRequest.updateMany({
      where: { id, status: "PENDING" },
      data: { status: input.approve ? "APPROVED" : "DENIED", decidedById: actor.id, decidedAt: now, decisionComment: comment },
    });
    if (count === 0) throw new ValidationError("Rapporten är redan avgjord eller avbruten."); // två admins samtidigt
    // Månaden får inte ha låsts sedan kontrollen ovan (radlås, se payroll-lock.ts). Låstes den nyss: försök igen, då blir det en justering.
    await assertMonthOpenTx(tx, date);
    if (input.approve && entry) {
      const wasApproved = entry.status === "APPROVED" || entry.status === "CORRECTED";
      const upd = await tx.workTimeEntry.updateMany({
        where: { id: entry.id, version: entry.version },
        data: {
          registeredMinutes: entry.registeredMinutes + r.minutes,
          overtimeMinutes: entry.overtimeMinutes + r.minutes,
          registeredEndsAt: new Date(entry.registeredEndsAt!.getTime() + r.minutes * 60_000),
          ...(wasApproved ? { approvedMinutes: (entry.approvedMinutes ?? entry.registeredMinutes) + r.minutes, status: "CORRECTED" as const, approvedAt: now, approvedById: actor.id } : {}),
          version: { increment: 1 },
        },
      });
      if (upd.count === 0) throw new ConflictError("Registreringen ändrades just nu. Försök igen.");
      if (wasApproved) {
        await tx.workTimeCorrection.create({
          data: {
            workTimeEntryId: entry.id,
            previousApprovedMinutes: entry.approvedMinutes,
            newApprovedMinutes: (entry.approvedMinutes ?? entry.registeredMinutes) + r.minutes,
            previousStatus: entry.status,
            newStatus: "CORRECTED",
            reason: `Godkänd extra tid: ${r.minutes} min. ${r.note ?? ""}`.trim().slice(0, 500),
            correctedById: actor.id,
          },
        });
      }
    }
    await writeAudit(tx, {
      actorId: actor.id,
      action: input.approve ? "OVERTIME_APPROVED" : "OVERTIME_DENIED",
      entityType: "OvertimeRequest",
      entityId: id,
      metadata: { minutes: r.minutes, workDate: date },
    });
    if (r.employee.userId) {
      await notify(tx, {
        userIds: [r.employee.userId],
        type: "OVERTIME_DECIDED",
        title: input.approve ? "Din extra tid är godkänd" : "Din extra tid är nekad",
        body: `${formatDateShort(localToInstant(date, "12:00"))}, ${r.minutes} min${comment ? `. ${comment}` : ""}`,
        linkPath: `/${r.employee.category === "BOLLPLOCKARE" ? "bollplockare" : "golfshop"}/timmar?m=${date.slice(0, 7)}`,
        entityType: "OvertimeRequest",
        entityId: id,
        at: now,
      });
    }
  });
  return { asAdjustment: false };
}

async function decideInLockedMonth(
  db: PrismaClient,
  actor: Actor,
  r: { id: string; approve: boolean; comment: string | null; date: string; year: number; month: number; minutes: number; note: string | null; employeeId: string; shiftId: string; userId: string | null; category: WorkCategory },
  now: Date,
): Promise<{ asAdjustment: boolean }> {
  const entry = r.approve ? await db.workTimeEntry.findUnique({ where: { shiftId: r.shiftId }, select: { id: true } }) : null;
  return db.$transaction(async (tx) => {
    const { count } = await tx.overtimeRequest.updateMany({
      where: { id: r.id, status: "PENDING" },
      data: { status: r.approve ? "APPROVED" : "DENIED", decidedById: actor.id, decidedAt: now, decisionComment: r.comment },
    });
    if (count === 0) throw new ValidationError("Rapporten är redan avgjord eller avbruten.");
    let asAdjustment = false;
    if (r.approve) {
      const report = await lockMonthRow(tx, r.year, r.month, "share");
      if (report.status !== "LOCKED") throw new ConflictError("Månaden öppnades just igen. Försök igen.");
      // Justeringen värderas, revisionsloggas och notifieras precis som en manuell justering (payroll-adjustments.ts).
      await createAdjustmentTx(tx, actor, { reportId: report.id, year: r.year, month: r.month, employeeId: r.employeeId, minutesDelta: r.minutes, date: r.date, reason: `Godkänd extra tid efter låsning: ${r.minutes} min. ${r.note ?? ""}`.trim().slice(0, 300), workTimeEntryId: entry?.id ?? null }, now);
      asAdjustment = true;
    }
    await writeAudit(tx, {
      actorId: actor.id,
      action: r.approve ? "OVERTIME_APPROVED" : "OVERTIME_DENIED",
      entityType: "OvertimeRequest",
      entityId: r.id,
      metadata: { minutes: r.minutes, workDate: r.date, lockedMonth: true, asAdjustment },
    });
    if (r.userId) {
      await notify(tx, {
        userIds: [r.userId],
        type: "OVERTIME_DECIDED",
        title: r.approve ? "Din extra tid är godkänd" : "Din extra tid är nekad",
        body: `${formatDateShort(localToInstant(r.date, "12:00"))}, ${r.minutes} min${r.approve ? ". Månaden var redan stängd, så tiden läggs till som en justering." : ""}${r.comment ? `. ${r.comment}` : ""}`,
        linkPath: `/${r.category === "BOLLPLOCKARE" ? "bollplockare" : "golfshop"}/timmar?m=${r.date.slice(0, 7)}`,
        entityType: "OvertimeRequest",
        entityId: r.id,
        at: now,
      });
    }
    return { asAdjustment };
  });
}

export async function listMyOvertime(db: DbClient, actor: Actor, category: WorkCategory): Promise<OvertimeRow[]> {
  const me = await myEmployee(db, actor, category);
  const rows = await db.overtimeRequest.findMany({ where: { employeeId: me.id }, include, orderBy: { createdAt: "desc" }, take: 20 });
  return rows.map((r) => toRow(r as unknown as Rec));
}

export async function listOvertimeForAdmin(db: DbClient, actor: Actor): Promise<{ pending: OvertimeRow[]; recent: OvertimeRow[] }> {
  if (!can(actor.role, "overtime:decide")) throw new ForbiddenError();
  const [pending, recent] = await Promise.all([
    db.overtimeRequest.findMany({ where: { status: "PENDING" }, include, orderBy: { createdAt: "asc" } }),
    db.overtimeRequest.findMany({ where: { status: { not: "PENDING" } }, include, orderBy: { updatedAt: "desc" }, take: 15 }),
  ]);
  return { pending: pending.map((r) => toRow(r as unknown as Rec)), recent: recent.map((r) => toRow(r as unknown as Rec)) };
}
