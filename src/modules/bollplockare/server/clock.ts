import { can } from "@/domain/roles";
import { addDaysToDateString, dateStringToDbDate, dbDateToString, formatTime, localToInstant, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import { adminUserIds, notify } from "@/server/services/notifications";
import type { Actor } from "@/server/services/pay-rates";
import { autoCloseForgottenEntries } from "./forgotten";
import { CLOCK_IN_MESSAGE, type ClockInAvailability, type RangeDay, clockInAvailability } from "../domain/range-time";
import { type PositionConfig, type PositionSample, assessPosition } from "../domain/tracking";
import { sessionTotals } from "../domain/worktime";
import { type BollplockareSettingsData, type WorkAreaData, getRangeDay, getSettings, getWorkArea } from "./settings";

/**
 * Klocka in/ut för bollplockare. ALLA regler avgörs här på servern; gränssnittet visar bara resultatet.
 *  - Positionen läses EN gång vid incheckning och EN gång vid utcheckning. Ingen löpande spårning, inga pauser.
 *  - Incheckning kräver att man är på golfanläggningen. Utcheckning utanför området (eller utan pålitlig position) går att göra
 *    men kräver en angiven sluttid och förklaring, och passet märks "Kräver granskning". Bara godkänd tid ger ersättning.
 *  - Serverns klocka är den enda tidskällan. Klientens position kan bara göra en mätning "äldre", aldrig ändra tiden.
 *  - Allt som kan ske samtidigt från flera flikar/enheter serialiseras med en radlåsning på sessionen plus unika index i databasen.
 *  - Inga koordinater sparas: bara avstånd från områdets gräns och noggrannhet.
 */

export type ClockErrorCode =
  | "NO_SHIFT" | "TOO_EARLY" | "CLOSED_DAY" | "WINDOW_ENDED" | "CANCELLED" | "NOT_PUBLISHED" | "ALREADY_ACTIVE" | "ALREADY_DONE"
  | "AREA_NOT_CONFIGURED" | "GPS_UNRELIABLE" | "OUTSIDE_AREA" | "GPS_REQUIRED" | "NOT_ACTIVE" | "CONFLICT" | "END_TIME_REQUIRED" | "INVALID_END_TIME" | "NOTE_REQUIRED";

export type ClockFailure = { ok: false; code: ClockErrorCode; message: string; secondsUntil?: number; opensAt?: Date; distanceM?: number };

const fail = (code: ClockErrorCode, message: string, extra: Partial<ClockFailure> = {}): ClockFailure => ({ ok: false, code, message, ...extra });

async function bollplockareOf(db: DbClient, actor: Actor) {
  if (!can(actor.role, "worktime:clock")) throw new ForbiddenError();
  const e = await db.employee.findFirst({
    where: { userId: actor.id, category: "BOLLPLOCKARE", status: "ACTIVE" },
    select: { id: true, firstName: true, lastName: true },
  });
  if (!e) throw new ForbiddenError("Du har ingen aktiv anställning som bollplockare.");
  return e;
}

function positionConfig(settings: BollplockareSettingsData, area: WorkAreaData): PositionConfig {
  return { rings: area.rings, marginM: area.marginMeters, maxAccuracyM: settings.maxAccuracyMeters, staleAfterSeconds: settings.staleAfterSeconds };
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
  pausedMinutes: number;
  registeredMinutes: number;
  /** Märkt för granskning (utcheckat utanför området, glömd utcheckning m.m.). */
  needsReview: boolean;
  reviewReasons: string[];
  status: "PRELIMINARY" | "APPROVED" | "CORRECTED" | "ABSENT" | "VOID";
};

export type MyClockState = {
  employee: { id: string; firstName: string };
  serverNow: Date;
  settings: Pick<BollplockareSettingsData, "maxAccuracyMeters" | "checkInMarginMinutes" | "clockOutReminderMinutes" | "maxShiftMinutes">;
  areaConfigured: boolean;
  /** Dagens (eller pågående) pass, eller null. */
  shift: { id: string; date: string; approvalStatus: "PENDING" | "APPROVED" | "CHANGE_REQUESTED" | "APPROVED_AFTER_SWAP"; day: RangeDay } | null;
  availability: ClockInAvailability;
  active: ActiveSnapshot | null;
  finished: FinishedSummary | null;
};

/** Allt panelen behöver för att visa rätt läge direkt vid sidladdning (ingen JavaScript-timer är källa till sanning). */
export async function getMyClockState(db: DbClient, actor: Actor, now = new Date()): Promise<MyClockState> {
  const employee = await bollplockareOf(db, actor);
  const [settings, area] = await Promise.all([getSettings(db), getWorkArea(db)]);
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
    employee: { id: employee.id, firstName: employee.firstName },
    serverNow: now,
    settings: {
      maxAccuracyMeters: settings.maxAccuracyMeters,
      checkInMarginMinutes: settings.checkInMarginMinutes,
      clockOutReminderMinutes: settings.clockOutReminderMinutes,
      maxShiftMinutes: settings.maxShiftMinutes,
    },
    areaConfigured: area.configured,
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

const meters = (n: number) => `${Math.round(n)} m`;

export async function clockIn(
  db: PrismaClient,
  actor: Actor,
  input: { sample: PositionSample; now?: Date },
): Promise<({ ok: true; entryId: string; zone: "INSIDE" | "MARGIN"; startedAt: Date }) | ClockFailure> {
  const employee = await bollplockareOf(db, actor);
  const now = input.now ?? new Date();
  // Ett pass som glömdes från en tidigare dag avslutas först (preliminärt, flaggat för Admin), så att det aldrig hindrar den här incheckningen.
  await autoCloseForgottenEntries(db, now, { employeeId: employee.id });
  const [settings, area] = await Promise.all([getSettings(db), getWorkArea(db)]);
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

  // Positionen krävs, måste vara pålitlig och inom området (zon 1) eller säkerhetsmarginalen (zon 2).
  if (!area.configured) return fail("AREA_NOT_CONFIGURED", "Arbetsområdet är inte inställt än. Kontakta admin.");
  const verdict = assessPosition(input.sample, now, positionConfig(settings, area));
  if (verdict.status === "NO_POSITION") {
    return fail("GPS_REQUIRED", verdict.problem === "DENIED" ? "Du måste tillåta platsåtkomst för att kunna checka in." : "Din position kunde inte hämtas. Kontrollera GPS och försök igen.");
  }
  if (verdict.status === "UNRELIABLE") {
    return fail("GPS_UNRELIABLE", `Appen kan inte avgöra var du är just nu (${verdict.reason === "ACCURACY" ? `osäkerhet ±${Math.round(verdict.accuracyM ?? 0)} m` : "gammal eller ogiltig mätning"}). Gå till en plats med bättre mottagning och försök igen.`);
  }
  if (verdict.status === "OUTSIDE") {
    return fail("OUTSIDE_AREA", `Du befinner dig ${meters(verdict.distanceM)} utanför arbetsområdet (tillåten marginal ${area.marginMeters} m). Du kan bara checka in på golfanläggningen.`, { distanceM: verdict.distanceM });
  }

  const earliest = day.earliestCheckIn!;
  try {
    return await db.$transaction(async (tx) => {
      const entry = await tx.workTimeEntry.create({
        data: {
          shiftId: shift.id,
          employeeId: employee.id,
          workDate: shift.localDate,
          category: "BOLLPLOCKARE",
          source: "GPS",
          status: "PRELIMINARY",
          scheduledStartsAt: earliest,
          scheduledEndsAt: day.windowEnd,
          scheduledMinutes: 0,
          registeredStartsAt: now,
          registeredMinutes: 0,
        },
      });
      // Bara avstånd och noggrannhet sparas, aldrig koordinater.
      const session = await tx.bollplockareSession.create({
        data: {
          entryId: entry.id,
          gpsStatus: verdict.status,
          gpsStatusAt: now,
          lastPositionAt: now,
          lastAccuracyM: verdict.accuracyM,
          lastDistanceM: verdict.distanceM,
        },
      });
      await tx.gpsEvent.create({
        data: { sessionId: session.id, type: "CLOCK_IN", at: now, actorId: actor.id, data: { zone: verdict.status, distanceM: Math.round(verdict.distanceM), accuracyM: Math.round(verdict.accuracyM) } },
      });
      await writeAudit(tx, {
        actorId: actor.id,
        action: "BOLLPLOCKARE_CLOCK_IN",
        entityType: "WorkTimeEntry",
        entityId: entry.id,
        after: { shiftId: shift.id, startedAt: now.toISOString(), zone: verdict.status },
      });
      await notify(tx, {
        userIds: await adminUserIds(tx),
        type: "WORK_CLOCKED_IN",
        title: `${fullName(employee)} checkade in`,
        body: `Incheckning ${formatTime(now)} (rangen stänger ${day.closeTime?.replace(":", ".")}). Position: ${verdict.status === "INSIDE" ? "inom området" : "inom säkerhetsmarginalen"}.`,
        linkPath: `/admin/bollplockare/pass/${entry.id}`,
        entityType: "WorkTimeEntry",
        entityId: entry.id,
      });
      return { ok: true as const, entryId: entry.id, zone: verdict.status, startedAt: now };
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

/** "21.15" eller "21:15" till "21:15", annars null. */
function parseClockTime(raw: string): string | null {
  const m = /^(\d{1,2})[.:](\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? `${String(h).padStart(2, "0")}:${m[2]}` : null;
}

/**
 * Avslutar passet. Positionen läses en gång:
 *  - På plats (inom området eller säkerhetsmarginalen): passet avslutas nu.
 *  - Utanför området, osäker eller saknad position: utcheckningen går ändå att göra, men personen måste ange NÄR hen
 *    slutade och en kort förklaring. Passet märks då "Kräver granskning" och ingen tid betalas ut förrän admin godkänt den.
 */
export async function clockOut(
  db: PrismaClient,
  actor: Actor,
  input: { sample: PositionSample; now?: Date; away?: { endedAtTime: string; note: string } },
): Promise<ClockOutResult> {
  const employee = await bollplockareOf(db, actor);
  const now = input.now ?? new Date();
  const open = await openEntryFor(db, employee.id);
  if (!open?.bollplockareSession) return fail("NOT_ACTIVE", "Du är inte incheckad (kanske har du redan checkat ut på en annan flik eller enhet).");
  const sessionId = open.bollplockareSession.id;
  const [settings, area] = await Promise.all([getSettings(db), getWorkArea(db)]);
  const verdict = area.configured
    ? assessPosition(input.sample, now, positionConfig(settings, area))
    : ({ status: "NO_POSITION", problem: "UNAVAILABLE" } as const);
  const onSite = verdict.status === "INSIDE" || verdict.status === "MARGIN";

  // Bestäm sluttid. På plats: nu. Annars: den angivna tiden (kräver förklaring).
  let claimedEnd: Date | null = null;
  let awayReasons: string[] = [];
  if (!onSite) {
    const why =
      verdict.status === "OUTSIDE" ? `Utcheckad utanför området (${meters(verdict.distanceM)} från gränsen)`
      : verdict.status === "UNRELIABLE" ? "Utcheckad med osäker position"
      : "Utcheckad utan position";
    if (!input.away) {
      const message =
        verdict.status === "OUTSIDE"
          ? `Du är ${meters(verdict.distanceM)} utanför arbetsområdet. Har du redan slutat och åkt hem? Ange när du slutade och en kort förklaring, så skickas passet till Admin för granskning.`
          : verdict.status === "UNRELIABLE"
            ? "Appen kan inte avgöra var du är just nu. Gå ut på rangen och försök igen, eller ange när du slutade och en kort förklaring."
            : "Din position kunde inte hämtas. Försök igen, eller ange när du slutade och en kort förklaring.";
      return fail("END_TIME_REQUIRED", message, verdict.status === "OUTSIDE" ? { distanceM: verdict.distanceM } : {});
    }
    const time = parseClockTime(input.away.endedAtTime);
    if (!time) return fail("INVALID_END_TIME", "Ange sluttiden som klockslag, till exempel 21.15.");
    const note = input.away.note.trim();
    if (note.length < 3) return fail("NOTE_REQUIRED", "Skriv en kort förklaring (minst 3 tecken), till exempel \"glömde checka ut, åkte hem\".");
    const started = open.registeredStartsAt!;
    const today = stockholmDateOf(now);
    const candidates = [today, addDaysToDateString(today, -1)].map((d) => localToInstant(d, time)).filter((d) => d.getTime() <= now.getTime() && d.getTime() >= started.getTime());
    if (candidates.length === 0) return fail("INVALID_END_TIME", `Sluttiden ${time.replace(":", ".")} måste ligga efter incheckningen (${formatTime(started)}) och inte vara i framtiden.`);
    claimedEnd = new Date(Math.max(...candidates.map((c) => c.getTime())));
    awayReasons = [why, `Angiven sluttid ${formatTime(claimedEnd)}, utcheckning gjord ${formatTime(now)}`, `Förklaring: ${note.slice(0, 300)}`];
  }

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "BollplockareSession" WHERE id = ${sessionId} FOR UPDATE`;
    const session = await tx.bollplockareSession.findUniqueOrThrow({ where: { id: sessionId }, include: { pauses: true, entry: true } });
    const entry = session.entry;
    if (entry.registeredEndsAt || !entry.registeredStartsAt) return fail("NOT_ACTIVE", "Arbetspasset är redan avslutat.");

    // Utcheckning kan aldrig ligga före incheckning, även om klockan skulle gå fel. Ett för långt pass kapas aldrig för den som är på plats
    // (det märks i stället för granskning), men en angiven sluttid kapas vid längsta pass.
    const reasons = new Set(session.reviewReasons);
    let endedAt = claimedEnd ?? now;
    const cap = new Date(entry.registeredStartsAt.getTime() + settings.maxShiftMinutes * 60_000);
    if (claimedEnd && claimedEnd.getTime() > cap.getTime()) {
      endedAt = cap;
      reasons.add(`Angiven sluttid kapad vid längsta pass (${settings.maxShiftMinutes} min)`);
    }
    if (endedAt.getTime() < entry.registeredStartsAt.getTime()) endedAt = new Date(entry.registeredStartsAt.getTime());
    for (const r of awayReasons) reasons.add(r);
    if (!claimedEnd && now.getTime() - entry.registeredStartsAt.getTime() > settings.maxShiftMinutes * 60_000) reasons.add("Längre än längsta pass");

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

    if (session.clockOutReminderSentAt) reasons.add("Påmind om utcheckning");
    if (totals.registeredMinutes < 10) reasons.add("Mycket kort tid");
    if (totals.registeredMinutes > 12 * 60) reasons.add("Mycket lång tid");
    const reviewList = [...reasons];
    await tx.bollplockareSession.update({
      where: { id: sessionId },
      data: {
        pausedMinutes: totals.pausedMinutes,
        needsReview: reviewList.length > 0,
        reviewReasons: { set: reviewList },
        gpsStatus: verdict.status === "INSIDE" || verdict.status === "MARGIN" || verdict.status === "OUTSIDE" ? verdict.status : verdict.status === "UNRELIABLE" ? "UNRELIABLE" : "MISSING",
        gpsStatusAt: now,
        lastLat: null,
        lastLng: null,
        lastAccuracyM: "accuracyM" in verdict ? verdict.accuracyM : null,
        lastDistanceM: "distanceM" in verdict ? verdict.distanceM : null,
        trackSince: null,
        trackSamples: 0,
      },
    });
    await tx.gpsEvent.create({
      data: {
        sessionId,
        type: "CLOCK_OUT",
        at: endedAt,
        actorId: actor.id,
        data: {
          totalMinutes: totals.totalMinutes,
          registeredMinutes: totals.registeredMinutes,
          position: verdict.status,
          ...("distanceM" in verdict ? { distanceM: Math.round(verdict.distanceM) } : {}),
          ...(claimedEnd ? { claimedEndedAt: claimedEnd.toISOString(), pressedAt: now.toISOString(), away: true } : {}),
        },
      },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: "BOLLPLOCKARE_CLOCK_OUT",
      entityType: "WorkTimeEntry",
      entityId: entry.id,
      after: { endedAt: endedAt.toISOString(), registeredMinutes: totals.registeredMinutes, position: verdict.status, away: Boolean(claimedEnd) },
    });
    const h = Math.floor(totals.registeredMinutes / 60);
    await notify(tx, {
      userIds: await adminUserIds(tx),
      type: "WORK_CLOCKED_OUT",
      title: claimedEnd ? `${fullName(employee)} checkade ut utanför området` : `${fullName(employee)} checkade ut`,
      body: `${formatTime(entry.registeredStartsAt)}–${formatTime(endedAt)} · registrerad tid ${h} h ${totals.registeredMinutes % 60} min${claimedEnd ? `. ${awayReasons[0]}. Kräver granskning.` : "."}`,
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
}
