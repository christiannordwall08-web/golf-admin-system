import { genitive } from "@/domain/names";
import { formatTime } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { PrismaClient } from "@/server/db-client";
import type { Prisma } from "@/server/db-client";
import { fullName } from "@/server/queries/mappers";
import { adminUserIds, notify } from "@/server/services/notifications";
import { sessionTotals } from "../domain/worktime";
import { getSettings } from "./settings";

/**
 * Glömd utcheckning. En bollplockare som inte checkar ut hamnar annars i ett "pågående" pass för alltid: passet kan inte
 * godkännas eller korrigeras, blockerar månadens låsning och (via databasens regel om ett öppet pass åt gången) hindrar
 * personen från att checka in nästa dag. Därför stängs ett pass automatiskt när det varat längre än "längsta pass"
 * (en inställning, standard 3 timmar) eller arbetsdygnet är slut. Sluttiden sätts till gränsen och aldrig längre, så ett
 * glömt pass kan inte bli orimligt långt. Passet märks "Glömd utcheckning" och kräver granskning: admin bekräftar eller
 * rättar sluttiden. Inget löneavdrag och ingen automatisk utbetalning: bara godkänd tid ger ersättning.
 */

type Tx = Prisma.TransactionClient;

/**
 * Avslutar ett pågående pass vid `endedAt`: stänger en öppen paus, räknar tiden och rensar positionen.
 * `checkOutMethod`: AUTO när passet stängs av sig självt (glömd utcheckning), annars MANUAL (Admin avslutar passet).
 */
export async function finalizeOpenSession(
  tx: Tx,
  session: { id: string; reviewReasons: string[]; pauses: { id: string; startedAt: Date; endedAt: Date | null; voidedAt: Date | null }[] },
  entry: { id: string; shiftId: string; registeredStartsAt: Date },
  endedAtRaw: Date,
  extraReasons: string[],
  checkOutMethod: "AUTO" | "MANUAL" = "MANUAL",
): Promise<{ endedAt: Date; registeredMinutes: number; pausedMinutes: number; totalMinutes: number } | null> {
  const endedAt = endedAtRaw.getTime() > entry.registeredStartsAt.getTime() ? endedAtRaw : new Date(entry.registeredStartsAt.getTime());
  const pauses = session.pauses.map((p) => ({ ...p }));
  const openPause = pauses.find((p) => !p.endedAt && !p.voidedAt);
  if (openPause) {
    const pauseEnd = endedAt.getTime() > openPause.startedAt.getTime() ? endedAt : new Date(openPause.startedAt.getTime() + 1);
    await tx.gpsPause.update({ where: { id: openPause.id }, data: { endedAt: pauseEnd, endedBy: "ADMIN" } });
    openPause.endedAt = pauseEnd;
  }
  const totals = sessionTotals({ startedAt: entry.registeredStartsAt, endedAt, pauses: pauses.map((p) => ({ startedAt: p.startedAt, endedAt: p.endedAt, voided: p.voidedAt !== null })) });
  const { count } = await tx.workTimeEntry.updateMany({
    where: { id: entry.id, registeredEndsAt: null },
    data: { registeredEndsAt: endedAt, registeredMinutes: totals.registeredMinutes, version: { increment: 1 } },
  });
  if (count === 0) return null; // någon annan hann före
  await tx.shift.update({ where: { id: entry.shiftId }, data: { workStatus: "COMPLETED", version: { increment: 1 } } });
  const reasons = new Set([...session.reviewReasons, ...extraReasons]);
  if (totals.pausedMinutes > 0 || pauses.some((p) => !p.voidedAt)) reasons.add("Geografisk paus");
  await tx.bollplockareSession.update({
    where: { id: session.id },
    data: {
      pausedMinutes: totals.pausedMinutes,
      checkOutMethod,
      needsReview: true,
      reviewReasons: { set: [...reasons] },
      gpsStatus: "NONE",
      lastLat: null,
      lastLng: null,
      lastAccuracyM: null,
      lastDistanceM: null,
      trackSince: null,
      trackSamples: 0,
    },
  });
  return { endedAt, registeredMinutes: totals.registeredMinutes, pausedMinutes: totals.pausedMinutes, totalMinutes: totals.totalMinutes };
}

/**
 * Avslutar pass som varat längre än längsta pass, eller vars arbetsdygn är slut, utan utcheckning. Körs av de schemalagda
 * kontrollerna och innan en bollplockare checkar in eller öppnar sin panel (så att ett glömt pass aldrig hindrar nästa).
 * Returnerar antalet avslutade pass.
 */
export async function autoCloseForgottenEntries(db: PrismaClient, now: Date, opts: { employeeId?: string } = {}): Promise<number> {
  const settings = await getSettings(db);
  const limitMs = settings.maxShiftMinutes * 60_000;
  const open = await db.bollplockareSession.findMany({
    where: { entry: { source: "GPS", registeredEndsAt: null, ...(opts.employeeId ? { employeeId: opts.employeeId } : {}) } },
    include: { pauses: true, entry: { include: { shift: { select: { endsAt: true } }, employee: { select: { firstName: true, lastName: true, userId: true } } } } },
  });
  const stale = open.filter((s) => s.entry.registeredStartsAt && (now.getTime() - s.entry.registeredStartsAt.getTime() >= limitMs || s.entry.shift.endsAt <= now));
  let closed = 0;
  const admins = stale.length ? await adminUserIds(db) : [];
  for (const s of stale) {
    const start = s.entry.registeredStartsAt!;
    // Sluttid: längsta pass efter incheckning, men aldrig efter arbetsdygnets slut. Admin bekräftar sluttiden.
    const byLimit = new Date(start.getTime() + limitMs);
    const guess = byLimit < s.entry.shift.endsAt ? byLimit : s.entry.shift.endsAt;
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "BollplockareSession" WHERE id = ${s.id} FOR UPDATE`;
      const fresh = await tx.bollplockareSession.findUniqueOrThrow({ where: { id: s.id }, include: { pauses: true, entry: true } });
      if (fresh.entry.registeredEndsAt || !fresh.entry.registeredStartsAt) return null;
      const r = await finalizeOpenSession(tx, fresh, { id: fresh.entry.id, shiftId: fresh.entry.shiftId, registeredStartsAt: fresh.entry.registeredStartsAt }, guess, [
        `Glömd utcheckning: avslutad automatiskt kl ${formatTime(guess)} (längsta pass ${settings.maxShiftMinutes} min)`,
      ], "AUTO");
      if (!r) return null;
      await tx.gpsEvent.create({ data: { sessionId: s.id, type: "CLOCK_OUT", at: r.endedAt, actorId: null, data: { automatic: true, reason: "forgotten", registeredMinutes: r.registeredMinutes } } });
      await writeAudit(tx, { actorId: null, action: "BOLLPLOCKARE_AUTO_CLOCK_OUT", entityType: "WorkTimeEntry", entityId: fresh.entry.id, after: { endedAt: r.endedAt.toISOString(), registeredMinutes: r.registeredMinutes } });
      const name = fullName(s.entry.employee);
      if (s.entry.employee.userId) {
        await notify(tx, {
          userIds: [s.entry.employee.userId],
          type: "CLOCK_OUT_REMINDER",
          title: "Ditt pass stängdes automatiskt",
          body: `Du checkade inte ut. Passet stängdes kl ${formatTime(r.endedAt)} (längsta pass). Admin bekräftar sluttiden. Säg till Admin om du slutade tidigare eller senare.`,
          linkPath: "/bollplockare/timmar",
          entityType: "WorkTimeEntry",
          entityId: fresh.entry.id,
        });
      }
      await notify(tx, {
        userIds: admins,
        type: "CLOCK_OUT_REMINDER",
        title: `${genitive(name)} pass stängdes automatiskt`,
        body: `Ingen utcheckning. Stängt kl ${formatTime(r.endedAt)} vid längsta pass (${r.registeredMinutes} min). Bekräfta eller rätta sluttiden.`,
        linkPath: `/admin/bollplockare/pass/${fresh.entry.id}`,
        entityType: "WorkTimeEntry",
        entityId: fresh.entry.id,
      });
      return r;
    });
    if (result) closed++;
  }
  return closed;
}
