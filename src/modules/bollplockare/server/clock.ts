import { createHash, randomBytes } from "node:crypto";
import { can } from "@/domain/roles";
import { addDaysToDateString, dateStringToDbDate, dbDateToString, formatTime, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import { adminUserIds, notify } from "@/server/services/notifications";
import type { Actor } from "@/server/services/pay-rates";
import type { FileStorage } from "@/server/storage/file-storage";
import { prepareWorkPhoto, sameName, workPhotoKey } from "../domain/photo";
import { CLOCK_IN_MESSAGE, type ClockInAvailability, type RangeDay, clockInAvailability } from "../domain/range-time";
import { sessionTotals } from "../domain/worktime";
import { autoCloseForgottenEntries } from "./forgotten";
import { verifyQrToken } from "./qr-token";
import { type BollplockareSettingsData, getRangeDay, getSettings } from "./settings";

/**
 * Klocka in/ut för bollplockare med QR-kod. ALLA regler avgörs här på servern; gränssnittet visar bara resultatet.
 *  - Beviset är koden på skylten: man scannar den vid incheckning och utcheckning. Ingen position används eller sparas, ingen GPS.
 *  - Vem som scannar avgörs av inloggningen, inte av koden.
 *  - Utcheckning kräver (om Admin inte stängt av det) ett foto på färdig yta och att personen skriver sitt namn som intyg att tiden stämmer.
 *  - Serverns klocka är den enda tidskällan.
 *  - Allt som kan ske samtidigt från flera flikar/enheter serialiseras med en radlåsning på sessionen plus unika index i databasen.
 *  - Ett glömt pass stängs automatiskt vid längsta pass och märks för granskning (forgotten.ts).
 */

export type ClockErrorCode =
  | "NO_SHIFT" | "TOO_EARLY" | "CLOSED_DAY" | "WINDOW_ENDED" | "CANCELLED" | "NOT_PUBLISHED" | "ALREADY_ACTIVE" | "ALREADY_DONE"
  | "BAD_CODE" | "NOT_ACTIVE" | "CONFLICT" | "PHOTO_REQUIRED" | "INVALID_PHOTO" | "NAME_MISMATCH";

export type ClockFailure = { ok: false; code: ClockErrorCode; message: string; secondsUntil?: number; opensAt?: Date };

const fail = (code: ClockErrorCode, message: string, extra: Partial<ClockFailure> = {}): ClockFailure => ({ ok: false, code, message, ...extra });
export const BAD_CODE_MESSAGE = "Koden stämmer inte. Scanna koden på skylten på rangen igen. Har skylten bytts ut? Be admin om en ny.";

async function bollplockareOf(db: DbClient, actor: Actor) {
  if (!can(actor.role, "worktime:clock")) throw new ForbiddenError();
  const e = await db.employee.findFirst({
    where: { userId: actor.id, category: "BOLLPLOCKARE", status: "ACTIVE" },
    select: { id: true, firstName: true, lastName: true },
  });
  if (!e) throw new ForbiddenError("Du har ingen aktiv anställning som bollplockare.");
  return e;
}

/** Passet som gäller just nu: ett pågående, annars dagens, annars gårdagens om arbetsdygnet inte tagit slut. */
export async function findCurrentShift(db: DbClient, employeeId: string, now: Date, settings?: BollplockareSettingsData) {
  const today = stockholmDateOf(now);
  const yesterday = addDaysToDateString(today, -1);
  const shifts = await db.shift.findMany({
    where: {
      assignedEmployeeId: employeeId,
      openEnded: true,
      workStatus: { not: "CANCELLED" },
      localDate: { in: [dateStringToDbDate(yesterday), dateStringToDbDate(today)] },
    },
    include: { workTimeEntry: { include: { bollplockareSession: { include: { pauses: true } } } } },
    orderBy: { localDate: "asc" },
  });
  const s = settings ?? (await getSettings(db));
  const withDay = await Promise.all(shifts.map(async (shift) => ({ shift, day: await getRangeDay(db, dbDateToString(shift.localDate), s) })));
  return (
    withDay.find((x) => x.shift.workTimeEntry && !x.shift.workTimeEntry.registeredEndsAt) ??
    withDay.find((x) => dbDateToString(x.shift.localDate) === today) ??
    withDay.find((x) => now < x.day.windowEnd) ??
    null
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Tillstånd för bollplockarens panel
// ---------------------------------------------------------------------------------------------------------------------

export type ActiveSnapshot = {
  entryId: string;
  shiftId: string;
  startedAt: Date;
  /** Tid sedan incheckning enligt serverns klocka. */
  workedSeconds: number;
  /** Har personen varit incheckad längre än påminnelsetiden? Då visas "Du är fortfarande incheckad". */
  overdue: boolean;
  /** När passet stängs automatiskt om ingen checkar ut. */
  autoCloseAt: Date;
  serverNow: Date;
};

export type FinishedSummary = {
  entryId: string;
  startedAt: Date;
  endedAt: Date;
  totalMinutes: number;
  /** Paus i minuter (bara äldre pass har pauser). */
  pausedMinutes: number;
  registeredMinutes: number;
  /** Märkt för granskning (kort eller långt pass, glömd utcheckning, saknat foto m.m.). */
  needsReview: boolean;
  reviewReasons: string[];
  status: "PRELIMINARY" | "APPROVED" | "CORRECTED" | "ABSENT" | "VOID";
};

export type MyClockState = {
  employee: { id: string; firstName: string; fullName: string };
  serverNow: Date;
  settings: Pick<BollplockareSettingsData, "checkInMarginMinutes" | "clockOutReminderMinutes" | "maxShiftMinutes" | "photoRequired" | "signName">;
  /** Dagens (eller pågående) pass, eller null. */
  shift: { id: string; date: string; approvalStatus: "PENDING" | "APPROVED" | "CHANGE_REQUESTED" | "APPROVED_AFTER_SWAP"; day: RangeDay } | null;
  availability: ClockInAvailability;
  active: ActiveSnapshot | null;
  finished: FinishedSummary | null;
};

/** Allt panelen behöver för att visa rätt läge direkt vid sidladdning (ingen JavaScript-timer är källa till sanning). */
export async function getMyClockState(db: DbClient, actor: Actor, now = new Date()): Promise<MyClockState> {
  const employee = await bollplockareOf(db, actor);
  const settings = await getSettings(db);
  const current = await findCurrentShift(db, employee.id, now, settings);
  const entry = current?.shift.workTimeEntry ?? null;
  const session = entry?.bollplockareSession ?? null;
  const open = entry && !entry.registeredEndsAt;
  const availability = clockInAvailability({
    now,
    day: current?.day ?? null,
    shift: current ? { cancelled: current.shift.workStatus === "CANCELLED", published: current.shift.publicationStatus === "PUBLISHED" } : null,
    hasActiveEntry: Boolean(open),
    hasFinishedEntry: Boolean(entry?.registeredEndsAt),
  });
  const started = entry?.registeredStartsAt ?? null;
  return {
    employee: { id: employee.id, firstName: employee.firstName, fullName: fullName(employee) },
    serverNow: now,
    settings: {
      checkInMarginMinutes: settings.checkInMarginMinutes,
      clockOutReminderMinutes: settings.clockOutReminderMinutes,
      maxShiftMinutes: settings.maxShiftMinutes,
      photoRequired: settings.photoRequired,
      signName: settings.signName,
    },
    shift: current ? { id: current.shift.id, date: dbDateToString(current.shift.localDate), approvalStatus: current.shift.approvalStatus, day: current.day } : null,
    availability,
    active:
      open && entry && started
        ? {
            entryId: entry.id,
            shiftId: current!.shift.id,
            startedAt: started,
            workedSeconds: Math.max(0, (now.getTime() - started.getTime()) / 1000),
            overdue: now.getTime() - started.getTime() >= settings.clockOutReminderMinutes * 60_000,
            autoCloseAt: new Date(started.getTime() + settings.maxShiftMinutes * 60_000),
            serverNow: now,
          }
        : null,
    finished:
      entry?.registeredEndsAt && started
        ? {
            entryId: entry.id,
            startedAt: started,
            endedAt: entry.registeredEndsAt,
            totalMinutes: Math.round((entry.registeredEndsAt.getTime() - started.getTime()) / 60_000),
            pausedMinutes: session?.pausedMinutes ?? 0,
            registeredMinutes: entry.registeredMinutes,
            needsReview: Boolean(session?.needsReview),
            reviewReasons: session?.reviewReasons ?? [],
            status: entry.status,
          }
        : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Klocka in
// ---------------------------------------------------------------------------------------------------------------------

const looksLikeUniqueViolation = (e: unknown) => /one_open_gps_per_employee|WorkTimeEntry_shiftId_key|23505|Unique constraint/i.test(e instanceof Error ? e.message : String(e));

export async function clockIn(
  db: PrismaClient,
  actor: Actor,
  input: { token: string; now?: Date },
): Promise<({ ok: true; entryId: string; startedAt: Date }) | ClockFailure> {
  const employee = await bollplockareOf(db, actor);
  const now = input.now ?? new Date();
  if (!(await verifyQrToken(db, input.token))) return fail("BAD_CODE", BAD_CODE_MESSAGE);
  // Ett pass som glömdes från en tidigare dag avslutas först (preliminärt, flaggat för Admin), så att det aldrig hindrar den här incheckningen.
  await autoCloseForgottenEntries(db, now, { employeeId: employee.id });
  const settings = await getSettings(db);
  const current = await findCurrentShift(db, employee.id, now, settings);

  const availability = clockInAvailability({
    now,
    day: current?.day ?? null,
    shift: current ? { cancelled: current.shift.workStatus === "CANCELLED", published: current.shift.publicationStatus === "PUBLISHED" } : null,
    hasActiveEntry: Boolean(current?.shift.workTimeEntry && !current.shift.workTimeEntry.registeredEndsAt),
    hasFinishedEntry: Boolean(current?.shift.workTimeEntry?.registeredEndsAt),
  });
  if (availability.status === "TOO_EARLY") {
    return fail("TOO_EARLY", `Incheckning öppnar om ${Math.ceil(availability.secondsUntil / 60)} minuter.`, { secondsUntil: availability.secondsUntil, opensAt: availability.opensAt });
  }
  if (availability.status !== "AVAILABLE") return fail(availability.status, CLOCK_IN_MESSAGE[availability.status]);
  const { shift, day } = current!;
  const earliest = day.earliestCheckIn!;
  try {
    return await db.$transaction(async (tx) => {
      const entry = await tx.workTimeEntry.create({
        data: {
          shiftId: shift.id,
          employeeId: employee.id,
          workDate: shift.localDate,
          category: "BOLLPLOCKARE",
          source: "GPS", // internt namn från tiden med GPS: betyder "bollplockarens egen registrering" (inget om position)
          status: "PRELIMINARY",
          scheduledStartsAt: earliest,
          scheduledEndsAt: day.windowEnd,
          scheduledMinutes: 0,
          registeredStartsAt: now,
          registeredMinutes: 0,
        },
      });
      const session = await tx.bollplockareSession.create({ data: { entryId: entry.id, checkInMethod: "QR" } });
      await tx.gpsEvent.create({ data: { sessionId: session.id, type: "CLOCK_IN", at: now, actorId: actor.id, data: { method: "QR" } } });
      await writeAudit(tx, {
        actorId: actor.id,
        action: "BOLLPLOCKARE_CLOCK_IN",
        entityType: "WorkTimeEntry",
        entityId: entry.id,
        after: { shiftId: shift.id, startedAt: now.toISOString(), method: "QR" },
      });
      await notify(tx, {
        userIds: await adminUserIds(tx),
        type: "WORK_CLOCKED_IN",
        title: `${fullName(employee)} checkade in`,
        body: `Incheckning ${formatTime(now)} (rangen stänger ${day.closeTime?.replace(":", ".")}). Scannade koden på skylten.`,
        linkPath: `/admin/bollplockare/pass/${entry.id}`,
        entityType: "WorkTimeEntry",
        entityId: entry.id,
      });
      return { ok: true as const, entryId: entry.id, startedAt: now };
    });
  } catch (e) {
    if (looksLikeUniqueViolation(e)) return fail("ALREADY_ACTIVE", "Du är redan incheckad (på en annan flik eller enhet).");
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Klocka ut
// ---------------------------------------------------------------------------------------------------------------------

export type ClockOutResult = ({ ok: true } & FinishedSummary) | ClockFailure;

async function openEntryFor(db: DbClient, employeeId: string) {
  return db.workTimeEntry.findFirst({
    where: { employeeId, source: "GPS", registeredEndsAt: null },
    include: { bollplockareSession: { include: { pauses: true } } },
  });
}

/**
 * Avslutar passet. Personen har scannat koden, och (om Admin inte stängt av det) tagit ett foto på färdig yta och skrivit sitt namn
 * som intyg att tiden stämmer. Utcheckningen sker nu, enligt serverns klocka. Märks för granskning om passet är mycket kort eller långt,
 * längre än längsta pass, eller saknar foto. Bara godkänd tid ger ersättning.
 */
export async function clockOut(
  db: PrismaClient,
  storage: FileStorage,
  actor: Actor,
  input: { token: string; attestedName: string; photo?: Uint8Array | null; skipPhoto?: boolean; now?: Date },
): Promise<ClockOutResult> {
  const employee = await bollplockareOf(db, actor);
  const now = input.now ?? new Date();
  if (!(await verifyQrToken(db, input.token))) return fail("BAD_CODE", BAD_CODE_MESSAGE);
  const open = await openEntryFor(db, employee.id);
  if (!open?.bollplockareSession) return fail("NOT_ACTIVE", "Du är inte incheckad (kanske har du redan checkat ut på en annan flik eller enhet).");
  const sessionId = open.bollplockareSession.id;
  const settings = await getSettings(db);

  if (!sameName(input.attestedName, fullName(employee))) {
    return fail("NAME_MISMATCH", `Skriv ditt för- och efternamn precis som det står i systemet (${fullName(employee)}) för att intyga att tiden stämmer.`);
  }

  let photoKey: string | null = null;
  let photoMeta: { size: number; sha256: string } | null = null;
  const reasonsExtra: string[] = [];
  if (input.photo && input.photo.length > 0) {
    const prepared = prepareWorkPhoto(input.photo);
    if (!prepared.ok) return fail("INVALID_PHOTO", prepared.message);
    photoKey = workPhotoKey(dbDateToString(open.workDate), sessionId.toLowerCase(), randomBytes(8).toString("hex"));
    await storage.put(photoKey, prepared.photo.bytes);
    photoMeta = { size: prepared.photo.size, sha256: createHash("sha256").update(prepared.photo.bytes).digest("hex") };
  } else if (settings.photoRequired && !input.skipPhoto) {
    return fail("PHOTO_REQUIRED", "Ta ett foto på den färdiga rangen (utan personer) innan du checkar ut.");
  } else if (settings.photoRequired) {
    reasonsExtra.push("Foto saknas");
  }

  try {
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "BollplockareSession" WHERE id = ${sessionId} FOR UPDATE`;
      const session = await tx.bollplockareSession.findUniqueOrThrow({ where: { id: sessionId }, include: { pauses: true, entry: true } });
      const entry = session.entry;
      if (entry.registeredEndsAt || !entry.registeredStartsAt) return fail("NOT_ACTIVE", "Arbetspasset är redan avslutat.");

      // Utcheckning kan aldrig ligga före incheckning, även om klockan skulle gå fel.
      const endedAt = now.getTime() < entry.registeredStartsAt.getTime() ? new Date(entry.registeredStartsAt.getTime()) : now;
      // Tidigare pauser (från tiden före ändringen) avslutas vid utcheckning så att gamla pass fortfarande räknas rätt.
      const openPause = session.pauses.find((p) => !p.endedAt && !p.voidedAt);
      if (openPause) {
        const pauseEnd = endedAt.getTime() > openPause.startedAt.getTime() ? endedAt : new Date(openPause.startedAt.getTime() + 1);
        await tx.gpsPause.update({ where: { id: openPause.id }, data: { endedAt: pauseEnd, endedBy: "CLOCKED_OUT" } });
        openPause.endedAt = pauseEnd;
      }
      const totals = sessionTotals({
        startedAt: entry.registeredStartsAt,
        endedAt,
        pauses: session.pauses.map((p) => ({ startedAt: p.startedAt, endedAt: p.endedAt, voided: p.voidedAt !== null })),
      });

      const { count } = await tx.workTimeEntry.updateMany({
        where: { id: entry.id, registeredEndsAt: null },
        data: { registeredEndsAt: endedAt, registeredMinutes: totals.registeredMinutes, version: { increment: 1 } },
      });
      if (count === 0) return fail("CONFLICT", "Passet avslutades just nu på en annan flik eller enhet.");
      await tx.shift.update({ where: { id: entry.shiftId }, data: { workStatus: "COMPLETED", version: { increment: 1 } } });

      const reasons = new Set([...session.reviewReasons, ...reasonsExtra]);
      if (session.clockOutReminderSentAt) reasons.add("Påmind om utcheckning");
      if (totals.registeredMinutes < 10) reasons.add("Mycket kort tid");
      if (totals.registeredMinutes > 12 * 60) reasons.add("Mycket lång tid");
      else if (endedAt.getTime() - entry.registeredStartsAt.getTime() > settings.maxShiftMinutes * 60_000) reasons.add("Längre än längsta pass");
      const reviewList = [...reasons];
      await tx.bollplockareSession.update({
        where: { id: sessionId },
        data: {
          pausedMinutes: totals.pausedMinutes,
          needsReview: reviewList.length > 0,
          reviewReasons: { set: reviewList },
          checkOutMethod: "QR",
          attestedName: input.attestedName.trim().slice(0, 100),
          ...(photoKey && photoMeta ? { photoKey, photoMime: "image/jpeg", photoSize: photoMeta.size, photoSha256: photoMeta.sha256 } : {}),
        },
      });
      await tx.gpsEvent.create({ data: { sessionId, type: "CLOCK_OUT", at: endedAt, actorId: actor.id, data: { method: "QR", registeredMinutes: totals.registeredMinutes, photo: Boolean(photoKey) } } });
      await writeAudit(tx, {
        actorId: actor.id,
        action: "BOLLPLOCKARE_CLOCK_OUT",
        entityType: "WorkTimeEntry",
        entityId: entry.id,
        after: { endedAt: endedAt.toISOString(), registeredMinutes: totals.registeredMinutes, method: "QR", photo: Boolean(photoKey) },
      });
      const h = Math.floor(totals.registeredMinutes / 60);
      await notify(tx, {
        userIds: await adminUserIds(tx),
        type: "WORK_CLOCKED_OUT",
        title: `${fullName(employee)} checkade ut`,
        body: `${formatTime(entry.registeredStartsAt)}–${formatTime(endedAt)} · registrerad tid ${h} h ${totals.registeredMinutes % 60} min${reviewList.length > 0 ? `. Kräver granskning: ${reviewList[0]}.` : "."}`,
        linkPath: `/admin/bollplockare/pass/${entry.id}`,
        entityType: "WorkTimeEntry",
        entityId: entry.id,
      });
      return {
        ok: true as const,
        entryId: entry.id,
        startedAt: entry.registeredStartsAt,
        endedAt,
        totalMinutes: totals.totalMinutes,
        pausedMinutes: totals.pausedMinutes,
        registeredMinutes: totals.registeredMinutes,
        needsReview: reviewList.length > 0,
        reviewReasons: reviewList,
        status: entry.status,
      };
    });
    if (!result.ok && photoKey) await storage.delete(photoKey); // utcheckningen blev inte av: lämna ingen bild kvar
    return result;
  } catch (e) {
    if (photoKey) await storage.delete(photoKey);
    throw e;
  }
}
