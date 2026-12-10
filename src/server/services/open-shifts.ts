import { type Eligibility, openShiftEligibility } from "@/domain/open-shifts";
import { type WorkCategory, CATEGORY_HOME, can } from "@/domain/roles";
import { type ShiftIssue, buildShiftInterval } from "@/domain/shifts";
import { timeOffShiftOutcome } from "@/domain/time-off";
import { dateStringToDbDate, dbDateToString, formatDateLong, formatTimeRange, localToInstant, stockholmDateOf } from "@/domain/time";
import { openEndedWindow } from "@/modules/bollplockare/domain/range-time";
import { getRangeDay } from "@/modules/bollplockare/server/settings";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import { adminUserIds, notify } from "./notifications";
import type { Actor } from "./pay-rates";
import { isOverlapViolation, scheduleFor } from "./shifts";
import { employmentsOfSamePerson } from "./shifts-person";

/**
 * LEDIGA PASS (Planday-modellen). Admin lägger ut ett pass utan ansvarig. Behöriga i gruppen får en notis och kan:
 *  - ta passet direkt (autoAssign = först till kvarn), eller
 *  - anmäla intresse, varpå Admin väljer bland anmälningarna.
 * När någon får passet skapas en vanlig Shift i SAMMA transaktion som det lediga passet markeras tillsatt, så två
 * personer kan aldrig få samma pass (optimistisk låsning + unikt index på antagen anmälan + överlappsskydd på Shift).
 *
 * Alla regler för vem som får ta ett pass finns i `openShiftEligibility` (src/domain/open-shifts.ts).
 */

// ---------------------------------------------------------------------------------------------------------------------
// Inställningar
// ---------------------------------------------------------------------------------------------------------------------

export type SchedulingSettingsData = {
  autoApproveSwaps: boolean;
  openShiftAutoAssignDefault: boolean;
};
const DEFAULT_SETTINGS: SchedulingSettingsData = {
  autoApproveSwaps: false,
  openShiftAutoAssignDefault: true,
};

/** Läser inställningarna. Saknas raden gäller standardvärdena (inget skrivs vid läsning). */
export async function getSchedulingSettings(db: DbClient): Promise<SchedulingSettingsData> {
  const row = await db.schedulingSettings.findUnique({
    where: { id: "default" },
  });
  return row
    ? {
        autoApproveSwaps: row.autoApproveSwaps,
        openShiftAutoAssignDefault: row.openShiftAutoAssignDefault,
      }
    : DEFAULT_SETTINGS;
}

export async function updateSchedulingSettings(db: PrismaClient, actor: Actor, input: SchedulingSettingsData): Promise<void> {
  if (!can(actor.role, "settings:scheduling")) throw new ForbiddenError("Endast Admin får ändra inställningarna.");
  await db.$transaction(async (tx) => {
    const before = await getSchedulingSettings(tx);
    await tx.schedulingSettings.upsert({
      where: { id: "default" },
      create: { id: "default", ...input, updatedById: actor.id },
      update: { ...input, updatedById: actor.id },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: "SCHEDULING_SETTINGS_CHANGED",
      entityType: "SchedulingSettings",
      entityId: "default",
      before,
      after: input,
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Hjälpare
// ---------------------------------------------------------------------------------------------------------------------

const area = (c: WorkCategory) => CATEGORY_HOME[c];
const employeeLink = (c: WorkCategory) => `${area(c)}/lediga-pass`;
const adminLink = (id: string) => `/admin/lediga-pass/${id}`;

type OpenShiftLike = {
  id: string;
  category: WorkCategory;
  localDate: Date;
  startsAt: Date;
  endsAt: Date;
  openEnded: boolean;
};
/** "lördag 6 december 11.00–15.00" (pass utan fast sluttid: bara dagen). */
export function openShiftLabel(s: Pick<OpenShiftLike, "localDate" | "startsAt" | "endsAt" | "openEnded">): string {
  const day = formatDateLong(localToInstant(dbDateToString(s.localDate), "12:00"));
  return s.openEnded ? `${day} (till plockningen är klar)` : `${day} ${formatTimeRange(s.startsAt, s.endsAt)}`;
}

/**
 * Pass som kan krocka för var och en av de anställda. Krockar gäller PERSONEN: pass i personens andra anställning
 * (golfshop/bollplockare) räknas också. Varje rad bär id:t på den BEGÄRDA anställningen i `assignedEmployeeId`, så att
 * anroparna kan filtrera per anställd som tidigare.
 */
async function shiftsThatMayClash(db: DbClient, employeeIds: readonly string[], startsAt: Date, endsAt: Date) {
  if (employeeIds.length === 0) return [];
  const persons = await employmentsOfSamePerson(db, employeeIds);
  const all = [...new Set([...persons.values()].flat())];
  const rows = await db.shift.findMany({
    where: {
      assignedEmployeeId: { in: all },
      startsAt: { lt: endsAt },
      endsAt: { gt: startsAt },
      workStatus: { not: "CANCELLED" },
    },
    select: {
      id: true,
      assignedEmployeeId: true,
      category: true,
      startsAt: true,
      endsAt: true,
      workStatus: true,
    },
  });
  return employeeIds.flatMap((id) => {
    const mine = new Set(persons.get(id) ?? [id]);
    return rows.filter((r) => mine.has(r.assignedEmployeeId)).map((r) => ({ ...r, assignedEmployeeId: id }));
  });
}

/**
 * Vilka av personerna har en väntande eller godkänd ledighet den dagen? (Ledighet = personen har sagt att hen inte kan jobba.)
 * Ledighet i personens andra anställning räknas också.
 */
async function peopleOnLeave(db: DbClient, employeeIds: readonly string[], localDate: Date): Promise<Set<string>> {
  if (employeeIds.length === 0) return new Set();
  const persons = await employmentsOfSamePerson(db, employeeIds);
  const rows = await db.timeOffRequest.findMany({
    where: { employeeId: { in: [...new Set([...persons.values()].flat())] }, status: { in: ["PENDING", "APPROVED"] }, startDate: { lte: localDate }, endDate: { gte: localDate } },
    select: { employeeId: true },
  });
  const away = new Set(rows.map((r) => r.employeeId));
  return new Set(employeeIds.filter((id) => (persons.get(id) ?? [id]).some((x) => away.has(x))));
}

/** Har den anställda (någon av personens anställningar) en väntande eller godkänd ledighet den dagen? */
export async function isOnLeave(db: DbClient, employeeId: string, localDate: Date): Promise<boolean> {
  return (await peopleOnLeave(db, [employeeId], localDate)).has(employeeId);
}

/** Aktiva anställda i gruppen (med inloggning) som får ta passet just nu. Används för notiser. */
export async function eligibleRecipients(
  db: DbClient,
  os: Pick<OpenShiftLike, "category" | "startsAt" | "endsAt"> & { localDate?: Date },
  now: Date,
  excludeEmployeeIds: readonly string[] = [],
) {
  const group = await db.employee.findMany({
    where: {
      category: os.category,
      status: "ACTIVE",
      userId: { not: null },
      id: { notIn: [...excludeEmployeeIds] },
    },
    select: { id: true, userId: true, category: true, status: true },
  });
  const clashes = await shiftsThatMayClash(
    db,
    group.map((g) => g.id),
    os.startsAt,
    os.endsAt,
  );
  const onLeave = os.localDate ? await peopleOnLeave(db, group.map((g) => g.id), os.localDate) : new Set<string>();
  return group.filter(
    (e) =>
      openShiftEligibility({
        openShift: { ...os, status: "OPEN" },
        employee: e,
        otherShifts: clashes.filter((c) => c.assignedEmployeeId === e.id),
        onLeave: onLeave.has(e.id),
        now,
      }).eligible,
  );
}

async function myEmployee(db: DbClient, actor: Actor, category: WorkCategory) {
  if (!can(actor.role, "openshift:claim")) throw new ForbiddenError();
  const e = await db.employee.findFirst({
    where: { userId: actor.id, category },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      category: true,
      status: true,
      userId: true,
    },
  });
  if (!e) throw new ForbiddenError("Du har ingen anställning i den här gruppen.");
  return e;
}

async function eligibilityFor(
  db: DbClient,
  os: OpenShiftLike & { status: "OPEN" | "FILLED" | "CANCELLED" },
  employee: {
    id: string;
    category: WorkCategory;
    status: "ACTIVE" | "INACTIVE";
  },
  now: Date,
): Promise<Eligibility> {
  const others = await shiftsThatMayClash(db, [employee.id], os.startsAt, os.endsAt);
  const onLeave = (await peopleOnLeave(db, [employee.id], os.localDate)).has(employee.id);
  return openShiftEligibility({
    openShift: os,
    employee,
    otherShifts: others,
    onLeave,
    now,
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Admin: lägga ut, välja, dra in
// ---------------------------------------------------------------------------------------------------------------------

export type CreateOpenShiftInput = {
  category: WorkCategory;
  /** Stockholm-datum "YYYY-MM-DD". */
  date: string;
  /** "HH:mm". Ignoreras för bollplockare (passet utgår från rangens stängningstid). */
  from?: string;
  to?: string;
  endsNextDay?: boolean;
  notes?: string | null;
  /** Utelämnat = Admins förval i inställningarna. */
  autoAssign?: boolean;
  now?: Date;
};

export type CreateOpenShiftResult = { ok: true; id: string; notified: number } | { ok: false; issues: ShiftIssue[] };

export async function createOpenShift(db: PrismaClient, actor: Actor, input: CreateOpenShiftInput): Promise<CreateOpenShiftResult> {
  if (!can(actor.role, "openshift:manage")) throw new ForbiddenError("Endast Admin får lägga ut lediga pass.");
  const now = input.now ?? new Date();
  const notes = input.notes?.trim() || null;
  if (notes && notes.length > 200)
    return {
      ok: false,
      issues: [
        {
          code: "INVALID_TIMES",
          severity: "error",
          message: "Noteringen får vara högst 200 tecken.",
        },
      ],
    };

  const openEnded = input.category === "BOLLPLOCKARE";
  let startsAt: Date;
  let endsAt: Date;
  if (openEnded) {
    const window = openEndedWindow(await getRangeDay(db, input.date));
    if (!window)
      return {
        ok: false,
        issues: [
          {
            code: "INVALID_TIMES",
            severity: "error",
            message: "Rangen är stängd den dagen.",
          },
        ],
      };
    ({ startsAt, endsAt } = window);
  } else {
    const interval = buildShiftInterval({
      date: input.date,
      from: input.from ?? "",
      to: input.to ?? "",
      endsNextDay: input.endsNextDay,
    });
    if (!interval.ok) return { ok: false, issues: [interval.issue] };
    ({ startsAt, endsAt } = interval);
  }
  if (startsAt <= now)
    return {
      ok: false,
      issues: [
        {
          code: "ALREADY_ENDED",
          severity: "error",
          message: "Ett ledigt pass måste ligga i framtiden.",
        },
      ],
    };

  const autoAssign = input.autoAssign ?? (await getSchedulingSettings(db)).openShiftAutoAssignDefault;
  return db.$transaction(async (tx) => {
    const os = await tx.openShift.create({
      data: {
        category: input.category,
        startsAt,
        endsAt,
        localDate: dateStringToDbDate(openEnded ? input.date : stockholmDateOf(startsAt)),
        openEnded,
        notes,
        autoAssign,
        createdById: actor.id,
      },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: "OPEN_SHIFT_CREATED",
      entityType: "OpenShift",
      entityId: os.id,
      after: {
        category: os.category,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        autoAssign,
      },
    });
    const recipients = await eligibleRecipients(tx, os, now);
    const notified = await notify(tx, {
      userIds: recipients.flatMap((r) => (r.userId ? [r.userId] : [])),
      type: "OPEN_SHIFT_POSTED",
      title: `Ledigt pass: ${openShiftLabel(os)}`,
      body: [autoAssign ? "Först till kvarn." : "Anmäl intresse, Admin väljer.", notes].filter(Boolean).join(" "),
      linkPath: employeeLink(os.category),
      entityType: "OpenShift",
      entityId: os.id,
    });
    return { ok: true as const, id: os.id, notified };
  });
}

/** Admin väljer en intresseanmälan. */
export async function assignOpenShift(db: PrismaClient, actor: Actor, openShiftId: string, claimId: string, now = new Date()): Promise<{ shiftId: string }> {
  if (!can(actor.role, "openshift:manage")) throw new ForbiddenError("Endast Admin får tillsätta lediga pass.");
  const os = await db.openShift.findUnique({ where: { id: openShiftId } });
  if (!os) throw new NotFoundError("Det lediga passet finns inte.");
  const claim = await db.openShiftClaim.findUnique({
    where: { id: claimId },
    include: {
      employee: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          category: true,
          status: true,
          userId: true,
        },
      },
    },
  });
  if (!claim || claim.openShiftId !== os.id) throw new NotFoundError("Anmälan finns inte.");
  if (claim.status !== "PENDING") throw new ConflictError("Anmälan är inte längre aktiv.");
  const elig = await eligibilityFor(db, os, claim.employee, now);
  if (!elig.eligible) throw new ValidationError(elig.reason === "OVERLAP" ? "Personen har fått ett pass som krockar." : elig.reason === "ON_LEAVE" ? "Personen har ansökt om eller fått ledigt den dagen." : elig.message);
  return fill(db, os, claim.employee, actor.id, now, false);
}

/** Varför en person inte kan få passet, i tredje person för Admin. */
const ADMIN_BLOCK_MESSAGE: Record<string, string> = {
  OVERLAP: "Har ett pass som krockar",
  ON_LEAVE: "Har ansökt om eller fått ledigt",
  INACTIVE: "Inte aktiv",
  CATEGORY_MISMATCH: "Annan grupp",
  NOT_OPEN: "Passet är inte ledigt",
  ALREADY_STARTED: "Passet har börjat",
  NO_EMPLOYMENT: "Ingen anställning",
};

export type OpenShiftCandidate = {
  employeeId: string;
  name: string;
  /** Har ett konto och kan få notiser och bekräfta passet i appen. */
  hasLogin: boolean;
  /** Antal pass (ej inställda) samma månad, för en rättvis fördelning. */
  shiftsThisMonth: number;
  /** Har anmält intresse för just det här passet. */
  claimed: boolean;
  /** null = kan få passet. Annars varför inte. */
  blockedBy: string | null;
};

/**
 * Alla aktiva i passets grupp (butik eller bollplockare), med om de kan få passet. Sorterat: de som kan först, de som
 * anmält intresse överst, sedan de med minst antal pass den månaden. Används när Admin vill välja själv ("Jag väljer").
 */
export async function listOpenShiftCandidates(db: DbClient, actor: Actor, openShiftId: string, now = new Date()): Promise<OpenShiftCandidate[]> {
  if (!can(actor.role, "openshift:manage")) throw new ForbiddenError();
  const os = await db.openShift.findUnique({ where: { id: openShiftId }, include: { claims: { where: { status: "PENDING" }, select: { employeeId: true } } } });
  if (!os) throw new NotFoundError("Det lediga passet finns inte.");
  const people = await db.employee.findMany({
    where: { category: os.category, status: "ACTIVE" },
    select: { id: true, firstName: true, lastName: true, category: true, status: true, userId: true },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
  });
  const ids = people.map((p) => p.id);
  const [clashes, onLeave] = await Promise.all([shiftsThatMayClash(db, ids, os.startsAt, os.endsAt), peopleOnLeave(db, ids, os.localDate)]);
  const month = dbDateToString(os.localDate).slice(0, 7);
  const [y, m] = month.split("-").map(Number);
  const nextMonth = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const counts = ids.length
    ? await db.shift.groupBy({
        by: ["assignedEmployeeId"],
        where: { assignedEmployeeId: { in: ids }, workStatus: { not: "CANCELLED" }, localDate: { gte: dateStringToDbDate(`${month}-01`), lt: dateStringToDbDate(nextMonth) } },
        _count: { _all: true },
      })
    : [];
  const countOf = new Map(counts.map((c) => [c.assignedEmployeeId, c._count._all]));
  const claimed = new Set(os.claims.map((c) => c.employeeId));
  const rows = people.map((p) => {
    const elig = openShiftEligibility({
      openShift: os,
      employee: p,
      otherShifts: clashes.filter((c) => c.assignedEmployeeId === p.id),
      onLeave: onLeave.has(p.id),
      now,
    });
    return {
      employeeId: p.id,
      name: fullName(p),
      hasLogin: p.userId !== null,
      shiftsThisMonth: countOf.get(p.id) ?? 0,
      claimed: claimed.has(p.id),
      blockedBy: elig.eligible ? null : (ADMIN_BLOCK_MESSAGE[elig.reason] ?? elig.message),
    };
  });
  return rows.sort(
    (a, b) =>
      Number(a.blockedBy !== null) - Number(b.blockedBy !== null) ||
      Number(b.claimed) - Number(a.claimed) ||
      a.shiftsThisMonth - b.shiftsThisMonth ||
      a.name.localeCompare(b.name, "sv"),
  );
}

/**
 * Admin ger passet direkt till en person (även någon som inte anmält intresse). Samma regler och samma låsning som när
 * någon tar passet. Har personen inte anmält sig själv måste hen bekräfta passet som vanligt.
 */
export async function assignOpenShiftTo(db: PrismaClient, actor: Actor, openShiftId: string, employeeId: string, now = new Date()): Promise<{ shiftId: string }> {
  if (!can(actor.role, "openshift:manage")) throw new ForbiddenError("Endast Admin får tillsätta lediga pass.");
  const os = await db.openShift.findUnique({ where: { id: openShiftId } });
  if (!os) throw new NotFoundError("Det lediga passet finns inte.");
  const employee = await db.employee.findUnique({
    where: { id: employeeId },
    select: { id: true, firstName: true, lastName: true, category: true, status: true, userId: true },
  });
  if (!employee) throw new NotFoundError("Personen finns inte.");
  const elig = await eligibilityFor(db, os, employee, now);
  if (!elig.eligible) throw new ValidationError(`${fullName(employee)}: ${ADMIN_BLOCK_MESSAGE[elig.reason] ?? elig.message}.`);
  const claim = await db.openShiftClaim.findUnique({ where: { openShiftId_employeeId: { openShiftId: os.id, employeeId: employee.id } }, select: { status: true } });
  return fill(db, os, employee, actor.id, now, false, claim?.status === "PENDING");
}

// ---------------------------------------------------------------------------------------------------------------------
// Ledighet: personens pass blir lediga pass
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Anropas i SAMMA transaktion som en ledighet godkänns (time-off.ts). Personens kommande pass under perioden ställs in.
 * Publicerade pass (som andra räknar med) läggs ut som lediga pass med samma tider, och de som kan ta dem får en notis.
 * Utkast ställs bara in: schemat är inte klart än och Admin planerar om dem. Pass som redan börjat eller har tid
 * registrerad rörs aldrig (de syns som krock hos Admin som tidigare).
 */
export async function releaseShiftsForTimeOff(
  tx: DbClient,
  input: { employeeIds: readonly string[]; startDate: string; endDate: string; actorUserId: string; now: Date },
): Promise<{ cancelled: number; released: number; notified: number }> {
  // Alla personens anställningar (golfshop och bollplockare): ledigheten gäller personen. Vilka pass som rörs avgörs av
  // samma regel som Admins kryssruta visar (`timeOffShiftOutcome`).
  const candidates = await tx.shift.findMany({
    where: {
      assignedEmployeeId: { in: [...input.employeeIds] },
      workStatus: { not: "CANCELLED" },
      localDate: { gte: dateStringToDbDate(input.startDate), lte: dateStringToDbDate(input.endDate) },
    },
    include: { workTimeEntry: { select: { id: true } } },
    orderBy: { startsAt: "asc" },
  });
  const shifts = candidates.filter((s) => timeOffShiftOutcome({ startsAt: s.startsAt, publicationStatus: s.publicationStatus, hasTimeEntry: s.workTimeEntry !== null }, input.now) !== "KEEP");
  if (shifts.length === 0) return { cancelled: 0, released: 0, notified: 0 };
  const { openShiftAutoAssignDefault } = await getSchedulingSettings(tx);
  let released = 0;
  let notified = 0;
  for (const shift of shifts) {
    const { count } = await tx.shift.updateMany({
      where: { id: shift.id, version: shift.version },
      data: { workStatus: "CANCELLED", cancelledAt: input.now, version: { increment: 1 } },
    });
    if (count === 0) throw new ConflictError("Ett av personens pass ändrades just nu. Försök igen.");
    await writeAudit(tx, {
      actorId: input.actorUserId,
      action: "SHIFT_CANCELLED",
      entityType: "Shift",
      entityId: shift.id,
      before: { workStatus: shift.workStatus },
      after: { workStatus: "CANCELLED" },
      metadata: { reason: "Ledighet godkänd" },
    });
    if (shift.publicationStatus !== "PUBLISHED") continue;
    const os = await tx.openShift.create({
      data: {
        category: shift.category,
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
        localDate: shift.localDate,
        openEnded: shift.openEnded,
        notes: shift.notes,
        autoAssign: openShiftAutoAssignDefault,
        createdById: input.actorUserId,
      },
    });
    released++;
    await writeAudit(tx, {
      actorId: input.actorUserId,
      action: "OPEN_SHIFT_CREATED",
      entityType: "OpenShift",
      entityId: os.id,
      after: { category: os.category, startsAt: os.startsAt.toISOString(), endsAt: os.endsAt.toISOString(), autoAssign: os.autoAssign },
      metadata: { fromShiftId: shift.id, reason: "TIME_OFF" },
    });
    // Personen med ledighet räknas inte (hens ledighet är redan godkänd i samma transaktion).
    const recipients = await eligibleRecipients(tx, os, input.now, input.employeeIds);
    notified += await notify(tx, {
      userIds: recipients.flatMap((r) => (r.userId ? [r.userId] : [])),
      type: "OPEN_SHIFT_POSTED",
      title: `Ledigt pass: ${openShiftLabel(os)}`,
      body: os.autoAssign ? "Först till kvarn." : "Anmäl intresse, Admin väljer.",
      linkPath: employeeLink(os.category),
      entityType: "OpenShift",
      entityId: os.id,
    });
  }
  return { cancelled: shifts.length, released, notified };
}

export async function cancelOpenShift(db: PrismaClient, actor: Actor, openShiftId: string, reason: string, now = new Date()): Promise<void> {
  if (!can(actor.role, "openshift:manage")) throw new ForbiddenError("Endast Admin får dra in lediga pass.");
  const text = reason.trim();
  if (text.length < 3) throw new ValidationError("Skriv en kort anledning.");
  const os = await db.openShift.findUnique({ where: { id: openShiftId } });
  if (!os) throw new NotFoundError("Det lediga passet finns inte.");
  if (os.status !== "OPEN") throw new ConflictError("Passet är redan tillsatt eller indraget.");
  await db.$transaction(async (tx) => {
    const { count } = await tx.openShift.updateMany({
      where: { id: os.id, version: os.version, status: "OPEN" },
      data: {
        status: "CANCELLED",
        cancelledAt: now,
        cancelledById: actor.id,
        cancelReason: text.slice(0, 300),
        version: { increment: 1 },
      },
    });
    if (count === 0) throw new ConflictError("Passet ändrades just nu. Ladda om sidan.");
    const pending = await tx.openShiftClaim.findMany({
      where: { openShiftId: os.id, status: "PENDING" },
      select: { id: true, employee: { select: { userId: true } } },
    });
    await tx.openShiftClaim.updateMany({
      where: { openShiftId: os.id, status: "PENDING" },
      data: { status: "REJECTED", decidedAt: now, decidedById: actor.id },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: "OPEN_SHIFT_CANCELLED",
      entityType: "OpenShift",
      entityId: os.id,
      metadata: { reason: text, pendingClaims: pending.length },
    });
    await notify(tx, {
      userIds: pending.flatMap((p) => (p.employee.userId ? [p.employee.userId] : [])),
      type: "OPEN_SHIFT_CANCELLED",
      title: `Det lediga passet ${openShiftLabel(os)} är indraget`,
      body: text,
      linkPath: employeeLink(os.category),
      entityType: "OpenShift",
      entityId: os.id,
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Personal: ta, anmäla intresse, återkalla
// ---------------------------------------------------------------------------------------------------------------------

export type ClaimResult = { assigned: true; shiftId: string } | { assigned: false };

/** Först till kvarn: man får passet direkt. Annars sparas en intresseanmälan och Admin får en notis. */
export async function claimOpenShift(db: PrismaClient, actor: Actor, openShiftId: string, now = new Date()): Promise<ClaimResult> {
  const os = await db.openShift.findUnique({ where: { id: openShiftId } });
  if (!os) throw new NotFoundError("Det lediga passet finns inte.");
  const me = await myEmployee(db, actor, os.category);
  const elig = await eligibilityFor(db, os, me, now);
  if (!elig.eligible)
    throw elig.reason === "NOT_OPEN" ? new ConflictError("Någon annan hann före, eller passet är indraget.") : new ValidationError(elig.message);

  if (os.autoAssign) {
    const { shiftId } = await fill(db, os, me, actor.id, now, true);
    return { assigned: true, shiftId };
  }

  await db.$transaction(async (tx) => {
    const existing = await tx.openShiftClaim.findUnique({
      where: {
        openShiftId_employeeId: { openShiftId: os.id, employeeId: me.id },
      },
    });
    if (existing?.status === "PENDING") return; // redan anmäld: idempotent
    if (existing && existing.status !== "WITHDRAWN") throw new ConflictError("Du har redan fått besked om det här passet.");
    if (existing)
      await tx.openShiftClaim.update({
        where: { id: existing.id },
        data: { status: "PENDING", decidedAt: null, decidedById: null },
      });
    else
      await tx.openShiftClaim.create({
        data: { openShiftId: os.id, employeeId: me.id },
      });
    await writeAudit(tx, {
      actorId: actor.id,
      action: "OPEN_SHIFT_CLAIMED",
      entityType: "OpenShift",
      entityId: os.id,
      after: { employeeId: me.id },
    });
    await notify(tx, {
      userIds: await adminUserIds(tx),
      type: "OPEN_SHIFT_CLAIMED",
      title: `${fullName(me)} vill ta det lediga passet ${openShiftLabel(os)}`,
      body: "Välj vem som får passet.",
      linkPath: adminLink(os.id),
      entityType: "OpenShift",
      entityId: os.id,
    });
  });
  return { assigned: false };
}

export async function withdrawClaim(db: PrismaClient, actor: Actor, openShiftId: string): Promise<void> {
  const os = await db.openShift.findUnique({ where: { id: openShiftId } });
  if (!os) throw new NotFoundError("Det lediga passet finns inte.");
  const me = await myEmployee(db, actor, os.category);
  await db.$transaction(async (tx) => {
    const { count } = await tx.openShiftClaim.updateMany({
      where: { openShiftId: os.id, employeeId: me.id, status: "PENDING" },
      data: { status: "WITHDRAWN" },
    });
    if (count === 0) throw new ConflictError("Du har ingen aktiv anmälan på passet.");
    await writeAudit(tx, {
      actorId: actor.id,
      action: "OPEN_SHIFT_CLAIM_WITHDRAWN",
      entityType: "OpenShift",
      entityId: os.id,
      after: { employeeId: me.id },
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Tillsättning (en transaktion)
// ---------------------------------------------------------------------------------------------------------------------

type FillEmployee = {
  id: string;
  firstName: string;
  lastName: string;
  category: WorkCategory;
  userId: string | null;
};
type FillOpenShift = OpenShiftLike & {
  version: number;
  notes: string | null;
  createdById: string;
};

/**
 * `employeeChose`: personen har själv tagit passet eller anmält intresse, så passet räknas som godkänt av hen direkt.
 * Ger Admin passet till någon som inte anmält sig (`assignOpenShiftTo`) är det false: personen bekräftar passet som vanligt.
 */
async function fill(
  db: PrismaClient,
  os: FillOpenShift,
  employee: FillEmployee,
  actorUserId: string,
  now: Date,
  auto: boolean,
  employeeChose = true,
): Promise<{ shiftId: string }> {
  try {
    return await db.$transaction(async (tx) => {
      const schedule = await scheduleFor(tx, os.category, os.startsAt);
      // Den anställda valde själv passet: det räknas som godkänt av hen från början.
      const shift = await tx.shift.create({
        data: {
          scheduleId: schedule.id,
          category: os.category,
          assignedEmployeeId: employee.id,
          originalEmployeeId: employee.id,
          startsAt: os.startsAt,
          endsAt: os.endsAt,
          localDate: os.localDate,
          publicationStatus: "PUBLISHED",
          approvalStatus: employeeChose ? "APPROVED" : "PENDING",
          openEnded: os.openEnded,
          notes: os.notes,
          createdById: os.createdById,
        },
      });
      await tx.shiftAssignmentHistory.create({
        data: {
          shiftId: shift.id,
          toEmployeeId: employee.id,
          reason: "OPEN_SHIFT",
          changedById: actorUserId,
          comment: auto ? "Tog ett ledigt pass (först till kvarn)" : employeeChose ? "Valdes till ett ledigt pass" : "Admin gav personen ett ledigt pass",
        },
      });
      if (employeeChose) {
        await tx.shiftApproval.create({
          data: {
            shiftId: shift.id,
            employeeId: employee.id,
            shiftVersion: shift.version,
            decision: "APPROVED",
            comment: "Ledigt pass",
          },
        });
      }

      // Låset: bara om passet fortfarande är ledigt och oförändrat. Annars rullas allt ovan tillbaka.
      const { count } = await tx.openShift.updateMany({
        where: { id: os.id, version: os.version, status: "OPEN" },
        data: {
          status: "FILLED",
          filledShiftId: shift.id,
          filledAt: now,
          version: { increment: 1 },
        },
      });
      if (count === 0) throw new ConflictError("Någon annan hann före, eller passet ändrades just nu.");

      await tx.openShiftClaim.upsert({
        where: {
          openShiftId_employeeId: {
            openShiftId: os.id,
            employeeId: employee.id,
          },
        },
        create: {
          openShiftId: os.id,
          employeeId: employee.id,
          status: "ACCEPTED",
          decidedAt: now,
          decidedById: actorUserId,
        },
        update: {
          status: "ACCEPTED",
          decidedAt: now,
          decidedById: actorUserId,
        },
      });
      const others = await tx.openShiftClaim.findMany({
        where: { openShiftId: os.id, status: "PENDING" },
        select: { employee: { select: { userId: true } } },
      });
      await tx.openShiftClaim.updateMany({
        where: { openShiftId: os.id, status: "PENDING" },
        data: { status: "REJECTED", decidedAt: now, decidedById: actorUserId },
      });

      await writeAudit(tx, {
        actorId: actorUserId,
        action: "OPEN_SHIFT_FILLED",
        entityType: "OpenShift",
        entityId: os.id,
        after: { shiftId: shift.id, employeeId: employee.id, auto },
      });

      const label = openShiftLabel(os);
      const schedulePath = `${area(os.category)}/schema`;
      if (employee.userId) {
        await notify(tx, {
          userIds: [employee.userId],
          type: "OPEN_SHIFT_ASSIGNED",
          title: `Du har fått passet ${label}`,
          body: employeeChose ? "Passet ligger nu i ditt schema." : "Admin har gett dig passet. Bekräfta det i ditt schema.",
          linkPath: schedulePath,
          entityType: "Shift",
          entityId: shift.id,
        });
      }
      await notify(tx, {
        userIds: others.flatMap((o) => (o.employee.userId ? [o.employee.userId] : [])),
        type: "OPEN_SHIFT_NOT_ASSIGNED",
        title: `Det lediga passet ${label} gick till någon annan`,
        body: "Tack för att du anmälde dig.",
        linkPath: employeeLink(os.category),
        entityType: "OpenShift",
        entityId: os.id,
      });
      if (auto) {
        await notify(tx, {
          userIds: await adminUserIds(tx),
          type: "OPEN_SHIFT_CLAIMED",
          title: `${fullName(employee)} tog det lediga passet ${label}`,
          body: "Tillsatt automatiskt (först till kvarn).",
          linkPath: adminLink(os.id),
          entityType: "OpenShift",
          entityId: os.id,
        });
      }
      return { shiftId: shift.id };
    });
  } catch (e) {
    if (isOverlapViolation(e)) throw new ConflictError("Personen har redan ett pass som krockar med det här.");
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Läsning
// ---------------------------------------------------------------------------------------------------------------------

export type AdminOpenShiftRow = {
  id: string;
  category: WorkCategory;
  label: string;
  date: string;
  status: "OPEN" | "FILLED" | "CANCELLED";
  autoAssign: boolean;
  notes: string | null;
  pendingClaims: number;
  filledBy: string | null;
  startsAt: Date;
  /** Ledigt men passet har redan börjat: ingen tog det ("Blev aldrig tillsatt"). Visas inte bland "Lediga just nu". */
  expired: boolean;
};

export async function listOpenShiftsForAdmin(db: DbClient, actor: Actor, opts: { includeClosedDays?: number; now?: Date } = {}): Promise<AdminOpenShiftRow[]> {
  if (!can(actor.role, "openshift:manage")) throw new ForbiddenError();
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - (opts.includeClosedDays ?? 30) * 86_400_000);
  const rows = await db.openShift.findMany({
    // Lediga pass som passerat utan att någon tog dem visas bara de senaste dagarna (annars växer listan för alltid).
    where: { OR: [{ status: "OPEN", startsAt: { gte: since } }, { updatedAt: { gte: since } }] },
    include: {
      claims: { where: { status: "PENDING" }, select: { id: true } },
      filledShift: {
        select: {
          assignedEmployee: { select: { firstName: true, lastName: true } },
        },
      },
    },
    orderBy: { startsAt: "asc" },
    take: 200,
  });
  return rows.map((r) => ({
    id: r.id,
    category: r.category,
    label: openShiftLabel(r),
    date: dbDateToString(r.localDate),
    status: r.status,
    autoAssign: r.autoAssign,
    notes: r.notes,
    pendingClaims: r.claims.length,
    filledBy: r.filledShift ? fullName(r.filledShift.assignedEmployee) : null,
    startsAt: r.startsAt,
    expired: r.status === "OPEN" && r.startsAt <= now,
  }));
}

export async function getOpenShiftForAdmin(db: DbClient, actor: Actor, id: string, now = new Date()) {
  if (!can(actor.role, "openshift:manage")) throw new ForbiddenError();
  const os = await db.openShift.findUnique({
    where: { id },
    include: {
      claims: {
        orderBy: { createdAt: "asc" },
        include: {
          employee: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              category: true,
              status: true,
            },
          },
        },
      },
      filledShift: {
        select: {
          id: true,
          assignedEmployee: { select: { firstName: true, lastName: true } },
        },
      },
      cancelledBy: { select: { name: true } },
    },
  });
  if (!os) throw new NotFoundError("Det lediga passet finns inte.");
  const clashes = await shiftsThatMayClash(
    db,
    os.claims.map((c) => c.employee.id),
    os.startsAt,
    os.endsAt,
  );
  return {
    id: os.id,
    category: os.category,
    label: openShiftLabel(os),
    status: os.status,
    autoAssign: os.autoAssign,
    notes: os.notes,
    filledBy: os.filledShift ? fullName(os.filledShift.assignedEmployee) : null,
    cancelReason: os.cancelReason,
    claims: os.claims.map((c) => {
      const elig = openShiftEligibility({
        openShift: os,
        employee: c.employee,
        otherShifts: clashes.filter((x) => x.assignedEmployeeId === c.employee.id),
        now,
      });
      return {
        id: c.id,
        name: fullName(c.employee),
        status: c.status,
        at: c.createdAt,
        blockedBy: c.status === "PENDING" && !elig.eligible ? elig.message : null,
      };
    }),
  };
}

export type EmployeeOpenShiftRow = {
  id: string;
  label: string;
  date: string;
  /** "11.00–15.00", eller null för pass utan fast sluttid (bollplockare). */
  time: string | null;
  autoAssign: boolean;
  notes: string | null;
  myClaim: "PENDING" | "ACCEPTED" | "REJECTED" | "WITHDRAWN" | null;
  /** null = du kan ta passet. Annars varför inte (t.ex. krock). */
  blockedBy: string | null;
};

/** Lediga pass i gruppen som ännu inte börjat, med den inloggades status. Bara egna uppgifter visas. */
export async function listOpenShiftsForEmployee(db: DbClient, actor: Actor, category: WorkCategory, now = new Date()): Promise<EmployeeOpenShiftRow[]> {
  const me = await myEmployee(db, actor, category);
  const rows = await db.openShift.findMany({
    where: { category, status: "OPEN", startsAt: { gt: now } },
    include: {
      claims: { where: { employeeId: me.id }, select: { status: true } },
    },
    orderBy: { startsAt: "asc" },
    take: 100,
  });
  const from = rows[0]?.startsAt;
  const to = rows.reduce<Date | undefined>((m, r) => (!m || r.endsAt > m ? r.endsAt : m), undefined);
  const mine = from && to ? await shiftsThatMayClash(db, [me.id], from, to) : [];
  return rows.map((r) => {
    const elig = openShiftEligibility({
      openShift: r,
      employee: me,
      otherShifts: mine,
      now,
    });
    return {
      id: r.id,
      label: openShiftLabel(r),
      date: dbDateToString(r.localDate),
      time: r.openEnded ? null : formatTimeRange(r.startsAt, r.endsAt),
      autoAssign: r.autoAssign,
      notes: r.notes,
      myClaim: r.claims[0]?.status ?? null,
      blockedBy: elig.eligible ? null : elig.message,
    };
  });
}

/** Antal lediga pass som den inloggade kan ta just nu (för startsidan och menyn). */
export async function countOpenShiftsICanTake(db: DbClient, actor: Actor, category: WorkCategory, now = new Date()): Promise<number> {
  const rows = await listOpenShiftsForEmployee(db, actor, category, now).catch(() => []);
  return rows.filter((r) => !r.blockedBy && r.myClaim !== "PENDING").length;
}
