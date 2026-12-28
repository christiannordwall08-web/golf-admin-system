import { can } from "@/domain/roles";
import { dbDateToString, formatTime, stockholmDateOf } from "@/domain/time";
import { isInPresenceWindow, presenceWindow } from "@/modules/bollplockare/domain/presence";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import { isMonthLocked } from "@/server/services/month-lock";
import { adminUserIds, notify } from "@/server/services/notifications";
import type { Actor } from "@/server/services/pay-rates";

/**
 * Vittneskontroll. En golfshopsanställd som jobbar idag (eller Admin) ser vilka bollplockare som är incheckade och kan bekräfta att de verkligen är
 * på plats ("Stämmer") eller ifrågasätta det ("Saknas"). Det är en människa som ser dem. Kontrollen är frivillig och vittnet kan själv vara
 * under 18, så den är INTE den vuxna tillsyn som krävs för minderåriga. "Saknas" märker passet för granskning och notifierar Admin.
 * Ingen position är inblandad.
 */
export type PresenceRow = {
  entryId: string;
  name: string;
  startedAt: Date;
  /** Passet pågår fortfarande. */
  active: boolean;
  endedAt: Date | null;
  witnessStatus: "OK" | "MISSING" | null;
  witnessByName: string | null;
  witnessNote: string | null;
};

/** Får personen göra vittneskontroll? Admin alltid, golfshopsanställd bara en dag hen själv jobbar i golfshopen. */
async function assertMayWitness(db: DbClient, actor: Actor, now: Date): Promise<void> {
  if (!can(actor.role, "presence:witness")) throw new ForbiddenError();
  if (actor.role === "ADMIN") return;
  const today = stockholmDateOf(now);
  const shift = await db.shift.findFirst({
    where: {
      category: "GOLFSHOP",
      workStatus: { not: "CANCELLED" },
      publicationStatus: "PUBLISHED",
      assignedEmployee: { userId: actor.id, status: "ACTIVE" },
      localDate: new Date(`${today}T00:00:00.000Z`),
    },
    select: { id: true },
  });
  if (!shift) throw new ForbiddenError("Du kan bara kontrollera närvaron en dag du själv jobbar i golfshopen.");
}

/** Dagens incheckade (och nyss utcheckade) bollplockare, för kontrollen. Tom lista om personen inte får kontrollera idag. */
export async function listPresenceToCheck(db: DbClient, actor: Actor, now: Date = new Date()): Promise<PresenceRow[] | null> {
  try {
    await assertMayWitness(db, actor, now);
  } catch (e) {
    if (e instanceof ForbiddenError) return null;
    throw e;
  }
  const w = presenceWindow(now);
  const rows = await db.bollplockareSession.findMany({
    where: { entry: { OR: [{ registeredEndsAt: null }, { registeredEndsAt: { gte: w.endedSince } }], registeredStartsAt: { gte: w.startedSince } } },
    select: {
      witnessStatus: true,
      witnessNote: true,
      witnessBy: { select: { name: true, email: true, employees: { select: { firstName: true, lastName: true }, take: 1 } } },
      entry: { select: { id: true, registeredStartsAt: true, registeredEndsAt: true, employee: { select: { firstName: true, lastName: true, userId: true } } } },
    },
    orderBy: { entry: { registeredStartsAt: "asc" } },
  });
  return rows
    // Egna pass visas inte: ingen kontrollerar sin egen närvaro.
    .filter((r) => r.entry.registeredStartsAt && r.entry.employee.userId !== actor.id)
    .map((r) => ({
      entryId: r.entry.id,
      name: fullName(r.entry.employee),
      startedAt: r.entry.registeredStartsAt!,
      active: r.entry.registeredEndsAt === null,
      endedAt: r.entry.registeredEndsAt,
      witnessStatus: r.witnessStatus === "OK" || r.witnessStatus === "MISSING" ? r.witnessStatus : null,
      witnessByName: r.witnessBy ? (r.witnessBy.employees[0] ? fullName(r.witnessBy.employees[0]) : (r.witnessBy.name ?? r.witnessBy.email)) : null,
      witnessNote: r.witnessNote,
    }));
}

/**
 * Bekräftar eller ifrågasätter att en bollplockare är på plats. "Saknas" kräver en kort förklaring, märker passet för granskning och
 * notifierar Admin direkt. Kan ändras (en ny bedömning ersätter den förra) och loggas.
 */
export async function setPresence(
  db: PrismaClient,
  actor: Actor,
  entryId: string,
  input: { status: "OK" | "MISSING"; note?: string },
  now: Date = new Date(),
): Promise<void> {
  await assertMayWitness(db, actor, now);
  if (input.status !== "OK" && input.status !== "MISSING") throw new ValidationError("Välj Stämmer eller Saknas.");
  const note = input.note?.trim() || null;
  if (input.status === "MISSING" && (!note || note.length < 3)) throw new ValidationError("Skriv kort vad du ser, till exempel att personen inte finns på rangen.");
  const session = await db.bollplockareSession.findUnique({
    where: { entryId },
    select: {
      id: true,
      reviewReasons: true,
      witnessBy: { select: { role: true } },
      entry: {
        select: {
          registeredStartsAt: true,
          registeredEndsAt: true,
          status: true,
          workDate: true,
          employee: { select: { firstName: true, lastName: true, userId: true } },
        },
      },
    },
  });
  if (!session) throw new NotFoundError("Passet finns inte.");
  // Ingen bekräftar sin egen närvaro (till exempel den som både jobbar i golfshopen och är incheckad som bollplockare).
  if (session.entry.employee.userId === actor.id) throw new ForbiddenError("Du kan inte kontrollera din egen närvaro.");
  if (actor.role !== "ADMIN") {
    // Golfshopens personal får bara kontrollera de pass de ser i listan: dagens pågående eller nyss avslutade.
    const entry = session.entry;
    if (!isInPresenceWindow({ startedAt: entry.registeredStartsAt, endedAt: entry.registeredEndsAt }, now)) {
      throw new ForbiddenError("Du kan bara kontrollera närvaron för dagens pass.");
    }
    if (entry.status !== "PRELIMINARY") throw new ForbiddenError("Passet är redan granskat av Admin.");
    const d = dbDateToString(entry.workDate);
    if (await isMonthLocked(db, Number(d.slice(0, 4)), Number(d.slice(5, 7)))) throw new ForbiddenError("Månaden är låst.");
    // Admins egen bedömning skrivs inte över av någon annan än Admin.
    if (session.witnessBy?.role === "ADMIN") throw new ForbiddenError("Admin har redan bedömt närvaron för det här passet.");
  }
  const name = fullName(session.entry.employee);
  await db.$transaction(async (tx) => {
    const reasons = new Set(session.reviewReasons.filter((r) => !r.startsWith("Närvaro ifrågasatt")));
    if (input.status === "MISSING") reasons.add(`Närvaro ifrågasatt: ${note}`);
    await tx.bollplockareSession.update({
      where: { id: session.id },
      data: {
        witnessStatus: input.status,
        witnessById: actor.id,
        witnessAt: now,
        witnessNote: note,
        ...(input.status === "MISSING" ? { needsReview: true } : {}),
        reviewReasons: { set: [...reasons] },
      },
    });
    await writeAudit(tx, { actorId: actor.id, action: input.status === "OK" ? "PRESENCE_CONFIRMED" : "PRESENCE_QUESTIONED", entityType: "WorkTimeEntry", entityId: entryId, metadata: { note } });
    if (input.status === "MISSING") {
      await notify(tx, {
        userIds: await adminUserIds(tx),
        type: "PRESENCE_MISSING",
        title: `${name} kan saknas på rangen`,
        body: `Incheckad ${session.entry.registeredStartsAt ? formatTime(session.entry.registeredStartsAt) : ""}. ${note}`,
        linkPath: `/admin/bollplockare/pass/${entryId}`,
        entityType: "WorkTimeEntry",
        entityId: entryId,
        at: now,
      });
    }
  });
}
