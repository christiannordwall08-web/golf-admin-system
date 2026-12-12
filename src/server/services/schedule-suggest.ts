import { type PersonSummary, type SuggestDay, type SuggestPerson, type Suggestion, buildSuggestion } from "@/domain/schedule-suggest";
import { isWeekendOrHoliday, swedishHolidayName } from "@/domain/swedish-holidays";
import { addDaysToDateString, dateStringToDbDate, dbDateToString, localToInstant, monthBounds, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { WorkCategory } from "@/domain/roles";
import { openEndedWindow } from "@/modules/bollplockare/domain/range-time";
import { getRangeDay } from "@/modules/bollplockare/server/settings";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ValidationError } from "@/server/errors";
import { assertCan, fullName } from "@/server/queries/mappers";
import type { Actor } from "./pay-rates";
import { createShift } from "./shifts";

/**
 * Schemaförslag för golfshopen och för bollplockarna, en grupp i taget, och bara för de personer Admin väljer: antingen de som kryssats i
 * för just det här förslaget (`personIds`), eller, när inget val skickas med, de som Admin markerat i profilen (`Employee.inScheduleSuggestions`).
 * Samlar in det som behövs, kör uträkningen i src/domain/schedule-suggest.ts och kan lägga in resultatet som UTKAST. Inget publiceras,
 * fastställs eller skickas till personalen härifrån: Admin granskar, ändrar och publicerar själv.
 * Bollplockarnas pass har ingen fast sluttid: passtiden är rangens öppettider den dagen, och dagar då rangen är stängd föreslås inte.
 */
export type SuggestParams = {
  /** Vilken grupp förslaget gäller. Saknas = golfshopen. */
  category?: WorkCategory;
  year: number;
  month: number;
  /** Veckodagar som ska bemannas: 1 = måndag … 7 = söndag. */
  weekdays: number[];
  /** Hur många av juniorerna som ska jobba varje sådan dag. */
  perDay: number;
  from: string;
  to: string;
  /** Röda dagar bemannas också, vilken veckodag de än infaller. */
  includeHolidays: boolean;
  /**
   * Vilka ur gruppen som ska ingå, valda av Admin för just det här förslaget (alla eller några). Saknas värdet används de som är
   * markerade under Personal (`inScheduleSuggestions`). En tom lista är ett fel: någon måste väljas.
   */
  personIds?: string[];
};

export const HISTORY_MONTHS = 3;

export type SuggestionView = {
  params: SuggestParams;
  suggestion: Suggestion;
  /** Personer som ingår, med uppgift om de saknar konto eller inte lämnat önskemål. */
  people: (PersonSummary & { hasAccount: boolean; submitted: boolean })[];
  /** Hur många dagar som bemannas (inklusive de som redan är fulla). */
  dayCount: number;
  /** Namn på röda dagar bland de föreslagna, för visning. */
  holidays: Record<string, string>;
};

const HHMM = /^\d{2}:\d{2}$/;

function validate(p: SuggestParams): void {
  if (!Number.isInteger(p.year) || !Number.isInteger(p.month) || p.month < 1 || p.month > 12) throw new ValidationError("Ogiltig månad.");
  if (!HHMM.test(p.from) || !HHMM.test(p.to) || p.to <= p.from) throw new ValidationError("Sluttiden måste vara efter starttiden.");
  if (!Number.isInteger(p.perDay) || p.perDay < 1 || p.perDay > 6) throw new ValidationError("Antal personer per dag ska vara mellan 1 och 6.");
  if (p.weekdays.length === 0 || p.weekdays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) throw new ValidationError("Välj minst en veckodag.");
  if (p.personIds !== undefined && p.personIds.length === 0) throw new ValidationError("Välj minst en person som ska ingå i förslaget.");
}

const isoWeekday = (date: string) => ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;

function datesOfMonth(year: number, month: number): string[] {
  const out: string[] = [];
  const first = `${year}-${String(month).padStart(2, "0")}-01`;
  for (let d = first; d.startsWith(first.slice(0, 8)); d = addDaysToDateString(d, 1)) out.push(d);
  return out;
}

async function collect(db: DbClient, p: SuggestParams, now: Date) {
  validate(p);
  const category: WorkCategory = p.category ?? "GOLFSHOP";
  const today = stockholmDateOf(now);
  const dates = datesOfMonth(p.year, p.month);
  const candidates = dates.filter((d) => d >= today && (p.weekdays.includes(isoWeekday(d)) || (p.includeHolidays && swedishHolidayName(d) !== null)));
  // Passtiden per dag: golfshopen har den tid Admin angett, bollplockarna rangens öppettider (stängda dagar tas bort).
  const slot = new Map<string, { s: Date; e: Date }>();
  for (const d of candidates) {
    if (category === "BOLLPLOCKARE") {
      const w = openEndedWindow(await getRangeDay(db, d));
      if (w) slot.set(d, { s: w.startsAt, e: w.endsAt });
    } else slot.set(d, { s: localToInstant(d, p.from), e: localToInstant(d, p.to) });
  }
  const wanted = candidates.filter((d) => slot.has(d));

  const employees = await db.employee.findMany({
    where: p.personIds ? { category, status: "ACTIVE", id: { in: p.personIds } } : { category, status: "ACTIVE", inScheduleSuggestions: true },
    select: { id: true, userId: true, firstName: true, lastName: true, availabilitySubmissions: { where: { year: p.year, month: p.month } } },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
  });
  const ids = employees.map((e) => e.id);
  const { start: monthStart, end: monthEnd } = monthBounds(p.year, p.month);
  const histStart = new Date(monthStart.getTime() - HISTORY_MONTHS * 31 * 86_400_000);

  const [timeOff, shifts, swaps] = await Promise.all([
    db.timeOffRequest.findMany({
      where: { employeeId: { in: ids }, status: { in: ["PENDING", "APPROVED"] }, endDate: { gte: dateStringToDbDate(dates[0]) }, startDate: { lte: dateStringToDbDate(dates[dates.length - 1]) } },
      select: { employeeId: true, startDate: true, endDate: true },
    }),
    db.shift.findMany({
      where: { assignedEmployeeId: { in: ids }, workStatus: { not: "CANCELLED" }, startsAt: { gte: histStart, lt: new Date(monthEnd.getTime() + 86_400_000) } },
      select: { assignedEmployeeId: true, category: true, startsAt: true, endsAt: true, localDate: true, openEnded: true },
    }),
    db.shiftSwapRequest.findMany({
      where: { requesterId: { in: ids }, status: "APPROVED", kind: { in: ["DIRECT", "OPEN", "EXCHANGE"] }, createdAt: { gte: histStart, lt: monthStart } },
      select: { requesterId: true },
    }),
  ]);

  const people: SuggestPerson[] = employees.map((e) => {
    const sub = e.availabilitySubmissions[0];
    const cannot = new Set((sub?.cannotDates ?? []).map(dbDateToString));
    for (const t of timeOff.filter((x) => x.employeeId === e.id)) {
      for (const d of wanted) if (d >= dbDateToString(t.startDate) && d <= dbDateToString(t.endDate)) cannot.add(d);
    }
    const existing = { shifts: 0, weekendShifts: 0, dates: new Set<string>() };
    const history = { minutes: 0, weekendShifts: 0, swapsAway: swaps.filter((s) => s.requesterId === e.id).length };
    const blocked = new Set<string>();
    for (const sh of shifts.filter((x) => x.assignedEmployeeId === e.id)) {
      const date = dbDateToString(sh.localDate);
      if (sh.startsAt >= monthStart && sh.startsAt < monthEnd) {
        if (sh.category === category) {
          existing.shifts++;
          if (isWeekendOrHoliday(date)) existing.weekendShifts++;
          existing.dates.add(date);
        }
      } else if (sh.startsAt < monthStart && sh.category === category && (category === "BOLLPLOCKARE" || !sh.openEnded)) {
        history.minutes += Math.round((sh.endsAt.getTime() - sh.startsAt.getTime()) / 60_000);
        if (isWeekendOrHoliday(date)) history.weekendShifts++;
      }
      for (const [d, t] of slot) if (sh.startsAt < t.e && sh.endsAt > t.s) blocked.add(d);
    }
    return { id: e.id, name: fullName(e), wantedShifts: sub?.wantedShifts ?? null, cannot, prefer: new Set((sub?.preferDates ?? []).map(dbDateToString)), blocked, existing, history };
  });

  const personIds = new Set(ids);
  const alreadyOn = new Map<string, number>();
  for (const sh of shifts) if (personIds.has(sh.assignedEmployeeId) && sh.category === category && sh.startsAt >= monthStart && sh.startsAt < monthEnd) {
    const d = dbDateToString(sh.localDate);
    alreadyOn.set(d, (alreadyOn.get(d) ?? 0) + 1);
  }
  const days: SuggestDay[] = wanted.map((d) => ({ date: d, weekend: isWeekendOrHoliday(d), need: Math.max(0, p.perDay - (alreadyOn.get(d) ?? 0)) }));
  const meta = new Map(employees.map((e) => [e.id, { hasAccount: !!e.userId, submitted: e.availabilitySubmissions.length > 0 }]));
  const holidays = Object.fromEntries(wanted.flatMap((d) => (swedishHolidayName(d) ? [[d, swedishHolidayName(d) as string]] : [])));
  return { people, days, meta, holidays };
}

export type SuggestionCandidate = { id: string; name: string; /** Markerad under Personal (förval i listan). */ included: boolean; hasAccount: boolean };

/** Alla aktiva i gruppen, så att Admin kan kryssa i vilka som ska ingå i förslaget. Skriver ingenting. */
export async function listSuggestionCandidates(db: DbClient, actor: Actor, category: WorkCategory): Promise<SuggestionCandidate[]> {
  assertCan(actor, "schedule:write");
  const rows = await db.employee.findMany({
    where: { category, status: "ACTIVE" },
    select: { id: true, userId: true, firstName: true, lastName: true, inScheduleSuggestions: true },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
  });
  return rows.map((e) => ({ id: e.id, name: fullName(e), included: e.inScheduleSuggestions, hasAccount: !!e.userId }));
}

/** Räknar ut ett förslag. Skriver ingenting. */
export async function getScheduleSuggestion(db: DbClient, actor: Actor, params: SuggestParams, now: Date = new Date()): Promise<SuggestionView> {
  assertCan(actor, "schedule:write");
  const { people, days, meta, holidays } = await collect(db, params, now);
  const suggestion = buildSuggestion({ people, days, from: params.from, to: params.to });
  return {
    params,
    suggestion,
    people: suggestion.people.map((p) => ({ ...p, ...(meta.get(p.personId) ?? { hasAccount: false, submitted: false }) })),
    dayCount: days.length,
    holidays,
  };
}

export type ApplyResult = { created: number; skipped: { date: string; name: string; reason: string }[] };

/**
 * Lägger in förslaget som UTKAST (publish: false), med samma kontroller som när Admin lägger in ett pass själv. Ett pass som inte går
 * att lägga in (till exempel en krock som uppstått sedan förslaget gjordes) hoppas över och redovisas. Publicerar aldrig.
 */
export async function applyScheduleSuggestion(db: PrismaClient, actor: Actor, params: SuggestParams, now: Date = new Date()): Promise<ApplyResult> {
  assertCan(actor, "schedule:write");
  const view = await getScheduleSuggestion(db, actor, params, now);
  const names = new Map(view.people.map((p) => [p.personId, p.name]));
  let created = 0;
  const skipped: ApplyResult["skipped"] = [];
  for (const a of view.suggestion.assignments) {
    const r = await createShift(db, actor, { employeeId: a.personId, date: a.date, from: params.from, to: params.to, publish: false, now });
    if (r.ok) created++;
    else skipped.push({ date: a.date, name: names.get(a.personId) ?? "", reason: r.issues.map((i) => i.message).join(" ") });
  }
  await writeAudit(db, {
    actorId: actor.id,
    action: "SCHEDULE_SUGGESTION_APPLIED",
    entityType: "Schedule",
    metadata: { category: params.category ?? "GOLFSHOP", year: params.year, month: params.month, people: view.people.length, created, skipped: skipped.length, unfilled: view.suggestion.unfilled.length },
  });
  return { created, skipped };
}
