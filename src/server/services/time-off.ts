import { z } from "zod";
import { CATEGORY_LABEL, type WorkCategory, can } from "@/domain/roles";
import { addDaysToDateString, dateStringToDbDate, dbDateToString, formatDateShort, localToInstant, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import { adminUserIds, notify } from "./notifications";
import { releaseShiftsForTimeOff } from "./open-shifts";
import type { Actor } from "./pay-rates";

/**
 * Ledighet och tillgänglighet. Personalen ansöker ("Jag kan inte jobba 12–14 dec" eller semester), Admin godkänner eller nekar.
 *
 *  - Ansökan ändrar aldrig några pass av sig själv. Admin ser vilka pass som krockar och ordnar dem (schema eller passbyte).
 *  - Vid schemaläggning varnar systemet om personen har en väntande eller godkänd ledighet den dagen (en varning som går att bekräfta).
 *  - Datumen är inklusive och räknas som Stockholm-datum. Man kan inte ansöka om dagar som redan varit.
 *  - Allt loggas i revisionsloggen och båda parter får notiser.
 */

export const TIME_OFF_KIND_LABEL = { UNAVAILABLE: "Kan inte jobba", VACATION: "Semester / ledig" } as const;
export const TIME_OFF_STATUS_LABEL = { PENDING: "Väntar på svar", APPROVED: "Godkänd", DENIED: "Nekad", CANCELLED: "Avbruten" } as const;
export const MAX_TIME_OFF_DAYS = 92;

export type TimeOffRow = {
  id: string;
  employeeId: string;
  employeeName: string;
  category: WorkCategory;
  kind: keyof typeof TIME_OFF_KIND_LABEL;
  status: keyof typeof TIME_OFF_STATUS_LABEL;
  startDate: string;
  endDate: string;
  note: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionComment: string | null;
  createdAt: Date;
};

const areaOf = (c: WorkCategory) => (c === "BOLLPLOCKARE" ? "bollplockare" : "golfshop");
export const timeOffEmployeePath = (c: WorkCategory) => `/${areaOf(c)}/ledighet`;
const ADMIN_PATH = "/admin/ledighet";

const periodLabel = (start: string, end: string) =>
  start === end ? formatDateShort(localToInstant(start, "12:00")) : `${formatDateShort(localToInstant(start, "12:00"))}–${formatDateShort(localToInstant(end, "12:00"))}`;

const rowSelect = { employee: { select: { id: true, firstName: true, lastName: true, category: true } }, decidedBy: { select: { name: true, email: true } } } as const;

type DbRow = {
  id: string; employeeId: string; kind: TimeOffRow["kind"]; status: TimeOffRow["status"]; startDate: Date; endDate: Date; note: string | null;
  decidedAt: Date | null; decisionComment: string | null; createdAt: Date;
  employee: { firstName: string; lastName: string; category: WorkCategory };
  decidedBy: { name: string | null; email: string } | null;
};

const toRow = (r: DbRow): TimeOffRow => ({
  id: r.id,
  employeeId: r.employeeId,
  employeeName: fullName(r.employee),
  category: r.employee.category,
  kind: r.kind,
  status: r.status,
  startDate: dbDateToString(r.startDate),
  endDate: dbDateToString(r.endDate),
  note: r.note,
  decidedBy: r.decidedBy ? (r.decidedBy.name ?? r.decidedBy.email) : null,
  decidedAt: r.decidedAt,
  decisionComment: r.decisionComment,
  createdAt: r.createdAt,
});

async function myEmployee(db: DbClient, actor: Actor, category: WorkCategory) {
  if (!can(actor.role, "timeoff:request")) throw new ForbiddenError();
  const e = await db.employee.findFirst({ where: { userId: actor.id, category, status: "ACTIVE" }, select: { id: true, firstName: true, lastName: true } });
  if (!e) throw new ForbiddenError("Du har ingen aktiv anställning i den här gruppen.");
  return e;
}

const requestSchema = z.object({
  kind: z.enum(["UNAVAILABLE", "VACATION"], { error: "Välj typ." }),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ange från-datum."),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ange till-datum."),
  note: z.string().trim().max(300, "Högst 300 tecken.").optional(),
});

/** Personalen ansöker om ledighet eller anger att de inte kan jobba vissa dagar. */
export async function createTimeOffRequest(
  db: PrismaClient,
  actor: Actor,
  input: { category: WorkCategory; kind: string; startDate: string; endDate: string; note?: string },
  now: Date = new Date(),
): Promise<TimeOffRow> {
  const me = await myEmployee(db, actor, input.category);
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Ogiltiga uppgifter.");
  const { kind, startDate, endDate } = parsed.data;
  const note = parsed.data.note?.trim() || null;
  const today = stockholmDateOf(now);
  if (Number.isNaN(Date.parse(startDate)) || Number.isNaN(Date.parse(endDate))) throw new ValidationError("Ogiltigt datum.");
  if (endDate < startDate) throw new ValidationError("Till-datumet kan inte vara före från-datumet.");
  if (startDate < today) throw new ValidationError("Du kan inte ansöka om dagar som redan varit.");
  const days = Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000);
  if (days > MAX_TIME_OFF_DAYS) throw new ValidationError(`Högst ${MAX_TIME_OFF_DAYS} dagar i taget.`);

  const overlap = await db.timeOffRequest.findFirst({
    where: { employeeId: me.id, status: { in: ["PENDING", "APPROVED"] }, startDate: { lte: dateStringToDbDate(endDate) }, endDate: { gte: dateStringToDbDate(startDate) } },
    select: { startDate: true, endDate: true },
  });
  if (overlap) throw new ValidationError(`Du har redan en ansökan som överlappar (${periodLabel(dbDateToString(overlap.startDate), dbDateToString(overlap.endDate))}). Avbryt den först om du vill ändra.`);

  const row = await db.$transaction(async (tx) => {
    const r = await tx.timeOffRequest.create({ data: { employeeId: me.id, kind, startDate: dateStringToDbDate(startDate), endDate: dateStringToDbDate(endDate), note }, include: rowSelect });
    await writeAudit(tx, { actorId: actor.id, action: "TIME_OFF_REQUESTED", entityType: "TimeOffRequest", entityId: r.id, after: { kind, startDate, endDate } });
    await notify(tx, {
      userIds: await adminUserIds(tx),
      type: "TIME_OFF_REQUESTED",
      title: `${fullName(me)} ansöker om ledighet`,
      body: `${TIME_OFF_KIND_LABEL[kind]} ${periodLabel(startDate, endDate)}${note ? `. ${note}` : ""}`,
      linkPath: ADMIN_PATH,
      entityType: "TimeOffRequest",
      entityId: r.id,
    });
    return r;
  });
  return toRow(row);
}

/** Personen avbryter sin egen ansökan (väntande eller godkänd, om den inte redan är slut). */
export async function cancelTimeOffRequest(db: PrismaClient, actor: Actor, id: string, now: Date = new Date()): Promise<void> {
  if (!can(actor.role, "timeoff:request")) throw new ForbiddenError();
  const r = await db.timeOffRequest.findUnique({ where: { id }, include: { employee: { select: { userId: true, firstName: true, lastName: true, category: true } } } });
  if (!r || r.employee.userId !== actor.id) throw new NotFoundError("Ansökan finns inte.");
  if (r.status !== "PENDING" && r.status !== "APPROVED") throw new ValidationError("Den här ansökan går inte att avbryta.");
  if (dbDateToString(r.endDate) < stockholmDateOf(now)) throw new ValidationError("Perioden är redan slut.");
  await db.$transaction(async (tx) => {
    await tx.timeOffRequest.update({ where: { id }, data: { status: "CANCELLED" } });
    await writeAudit(tx, { actorId: actor.id, action: "TIME_OFF_CANCELLED", entityType: "TimeOffRequest", entityId: id, before: { status: r.status } });
    await notify(tx, {
      userIds: await adminUserIds(tx),
      type: "TIME_OFF_CANCELLED",
      title: `${fullName(r.employee)} avbröt sin ${r.status === "APPROVED" ? "godkända " : ""}ledighet`,
      body: `${TIME_OFF_KIND_LABEL[r.kind]} ${periodLabel(dbDateToString(r.startDate), dbDateToString(r.endDate))}`,
      linkPath: ADMIN_PATH,
      entityType: "TimeOffRequest",
      entityId: id,
    });
  });
}

/**
 * Admin godkänner eller nekar. Ett nej kräver en kort anledning. Personen får en notis.
 * Vid godkännande med `releaseShifts: true` (kryssrutan i Admins formulär, förvald när det finns pass som krockar) ställs personens kommande pass under perioden in och de publicerade
 * läggs ut som lediga pass i samma transaktion (`releaseShiftsForTimeOff`), så att någon annan kan ta dem.
 */
export async function decideTimeOffRequest(
  db: PrismaClient,
  actor: Actor,
  id: string,
  input: { approve: boolean; comment?: string; releaseShifts?: boolean },
  now: Date = new Date(),
): Promise<{ cancelledShifts: number; releasedShifts: number }> {
  if (!can(actor.role, "timeoff:decide")) throw new ForbiddenError();
  const comment = input.comment?.trim() || null;
  if (!input.approve && (!comment || comment.length < 3)) throw new ValidationError("Skriv en kort anledning när du nekar.");
  const r = await db.timeOffRequest.findUnique({ where: { id }, include: { employee: { select: { userId: true, category: true } } } });
  if (!r) throw new NotFoundError("Ansökan finns inte.");
  if (r.status !== "PENDING") throw new ValidationError("Ansökan är redan avgjord eller avbruten.");
  const status = input.approve ? "APPROVED" : "DENIED";
  return db.$transaction(async (tx) => {
    // Villkoret i where gör att två admins som svarar samtidigt inte kan båda lyckas.
    const { count } = await tx.timeOffRequest.updateMany({ where: { id, status: "PENDING" }, data: { status, decidedById: actor.id, decidedAt: now, decisionComment: comment } });
    if (count === 0) throw new ValidationError("Ansökan är redan avgjord eller avbruten.");
    await writeAudit(tx, { actorId: actor.id, action: input.approve ? "TIME_OFF_APPROVED" : "TIME_OFF_DENIED", entityType: "TimeOffRequest", entityId: id, metadata: { startDate: dbDateToString(r.startDate), endDate: dbDateToString(r.endDate) } });
    const released =
      input.approve && input.releaseShifts === true
        ? await releaseShiftsForTimeOff(tx, { employeeId: r.employeeId, startDate: dbDateToString(r.startDate), endDate: dbDateToString(r.endDate), actorUserId: actor.id, now })
        : { cancelled: 0, released: 0, notified: 0 };
    if (r.employee.userId) {
      const removed = released.cancelled === 0 ? "" : released.cancelled === 1 ? ". Ditt pass under perioden är borttaget ur schemat." : `. Dina ${released.cancelled} pass under perioden är borttagna ur schemat.`;
      await notify(tx, {
        userIds: [r.employee.userId],
        type: "TIME_OFF_DECIDED",
        title: input.approve ? "Din ledighet är godkänd" : "Din ledighet är nekad",
        body: `${TIME_OFF_KIND_LABEL[r.kind]} ${periodLabel(dbDateToString(r.startDate), dbDateToString(r.endDate))}${comment ? `. ${comment}` : ""}${removed}`,
        linkPath: timeOffEmployeePath(r.employee.category),
        entityType: "TimeOffRequest",
        entityId: id,
      });
    }
    return { cancelledShifts: released.cancelled, releasedShifts: released.released };
  });
}

/** Mina ansökningar i en grupp (nyast först). */
export async function listMyTimeOff(db: DbClient, actor: Actor, category: WorkCategory, now: Date = new Date()): Promise<{ upcoming: TimeOffRow[]; past: TimeOffRow[] }> {
  const me = await myEmployee(db, actor, category);
  const rows = (await db.timeOffRequest.findMany({ where: { employeeId: me.id }, include: rowSelect, orderBy: { startDate: "desc" }, take: 100 })).map(toRow);
  const today = stockholmDateOf(now);
  return { upcoming: rows.filter((r) => r.endDate >= today && r.status !== "CANCELLED").reverse(), past: rows.filter((r) => r.endDate < today || r.status === "CANCELLED") };
}

export type TimeOffAdminRow = TimeOffRow & { conflicts: { shiftId: string; date: string }[] };

/** Admins översikt: väntande, kommande godkända och senaste historik. Varje rad visar pass som krockar. */
export async function listTimeOffForAdmin(db: DbClient, actor: Actor, now: Date = new Date()): Promise<{ pending: TimeOffAdminRow[]; upcoming: TimeOffAdminRow[]; history: TimeOffRow[] }> {
  if (!can(actor.role, "timeoff:decide")) throw new ForbiddenError();
  const today = stockholmDateOf(now);
  const all = (await db.timeOffRequest.findMany({ include: rowSelect, orderBy: [{ startDate: "asc" }], take: 500 })).map(toRow);
  const active = all.filter((r) => (r.status === "PENDING" || r.status === "APPROVED") && r.endDate >= today);
  const withConflicts = await Promise.all(
    active.map(async (r) => {
      const shifts = await db.shift.findMany({
        where: { assignedEmployeeId: r.employeeId, workStatus: { not: "CANCELLED" }, localDate: { gte: dateStringToDbDate(r.startDate), lte: dateStringToDbDate(r.endDate) } },
        select: { id: true, localDate: true },
        orderBy: { localDate: "asc" },
      });
      return { ...r, conflicts: shifts.map((s) => ({ shiftId: s.id, date: dbDateToString(s.localDate) })) };
    }),
  );
  return {
    pending: withConflicts.filter((r) => r.status === "PENDING"),
    upcoming: withConflicts.filter((r) => r.status === "APPROVED"),
    history: all.filter((r) => !active.includes(r)).slice(-30).reverse(),
  };
}

/** Ledighet som gäller en viss person och dag (väntande eller godkänd). Används för varningen vid schemaläggning. */
export async function timeOffOn(db: DbClient, employeeId: string, date: string): Promise<{ status: "PENDING" | "APPROVED"; kind: TimeOffRow["kind"] } | null> {
  const r = await db.timeOffRequest.findFirst({
    where: { employeeId, status: { in: ["PENDING", "APPROVED"] }, startDate: { lte: dateStringToDbDate(date) }, endDate: { gte: dateStringToDbDate(date) } },
    select: { status: true, kind: true },
    orderBy: { status: "asc" }, // APPROVED före PENDING
  });
  return r ? { status: r.status as "PENDING" | "APPROVED", kind: r.kind } : null;
}

export const timeOffLabel = (category: WorkCategory) => CATEGORY_LABEL[category];

export type SickReportResult = {
  date: string;
  day: "today" | "tomorrow";
  /** Pass som släppts som lediga pass (publicerade) eller ställts in (utkast). */
  releasedShifts: number;
  /** Pass som redan börjat eller har tid registrerad: de rörs inte. */
  startedShifts: number;
  /** Personen hade redan meddelat att hen inte kan jobba den dagen. */
  alreadyReported: boolean;
};

/**
 * "Jag är sjuk idag/imorgon". Sjukdom är en hälsouppgift: systemet sparar BARA att personen är ej tillgänglig den dagen (en godkänd
 * ledighet av typen UNAVAILABLE utan anteckning), aldrig orsak eller diagnos, och revisionsloggen innehåller inga hälsodetaljer.
 * Pass som inte börjat släpps via `releaseShiftsForTimeOff` (kollegorna i gruppen får notis om lediga pass); pass som redan börjat lämnas
 * orörda. Ingen löneeffekt: ingen tid registreras eller dras av. Dubbelklick ger ingen dublett (lås per person och dag).
 */
export async function reportSickForDay(
  db: PrismaClient,
  actor: Actor,
  input: { category: WorkCategory; day: string },
  now: Date = new Date(),
): Promise<SickReportResult> {
  const me = await myEmployee(db, actor, input.category);
  if (input.day !== "today" && input.day !== "tomorrow") throw new ValidationError("Välj idag eller imorgon.");
  const day = input.day;
  const today = stockholmDateOf(now);
  const date = day === "today" ? today : addDaysToDateString(today, 1);
  const dbDate = dateStringToDbDate(date);

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sick:${me.id}:${date}`}))`;
    const existing = await tx.timeOffRequest.findFirst({
      where: { employeeId: me.id, status: { in: ["PENDING", "APPROVED"] }, startDate: { lte: dbDate }, endDate: { gte: dbDate } },
      select: { id: true },
    });
    let requestId = existing?.id ?? null;
    if (!existing) {
      const r = await tx.timeOffRequest.create({ data: { employeeId: me.id, kind: "UNAVAILABLE", startDate: dbDate, endDate: dbDate, note: null, status: "APPROVED", decidedById: actor.id, decidedAt: now } });
      requestId = r.id;
    }
    const released = await releaseShiftsForTimeOff(tx, { employeeId: me.id, startDate: date, endDate: date, actorUserId: actor.id, now });
    const startedShifts = await tx.shift.count({ where: { assignedEmployeeId: me.id, workStatus: { not: "CANCELLED" }, localDate: dbDate } });
    const alreadyReported = !!existing && released.cancelled === 0;
    if (!alreadyReported) {
      await writeAudit(tx, {
        actorId: actor.id,
        action: "ABSENCE_REPORTED_SAME_DAY",
        entityType: "TimeOffRequest",
        entityId: requestId ?? undefined,
        metadata: { date, releasedShifts: released.cancelled, startedShifts },
      });
      await notify(tx, {
        userIds: await adminUserIds(tx),
        type: "TIME_OFF_REQUESTED",
        title: `${fullName(me)} kan inte jobba ${day === "today" ? "idag" : "imorgon"}`,
        body:
          released.cancelled > 0
            ? `${released.cancelled === 1 ? "1 pass är släppt" : `${released.cancelled} pass är släppta`} och kollegorna har fått veta.${startedShifts > 0 ? ` ${startedShifts} pass har redan börjat och är orörda.` : ""}`
            : startedShifts > 0
              ? `${startedShifts === 1 ? "1 pass har" : `${startedShifts} pass har`} redan börjat och är orört. Ta kontakt med personen.`
              : "Personen hade inga pass den dagen.",
        linkPath: ADMIN_PATH,
        entityType: "TimeOffRequest",
        entityId: requestId ?? undefined,
      });
    }
    return { date, day, releasedShifts: released.cancelled, startedShifts, alreadyReported };
  });
}
