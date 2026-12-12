import { DateTime } from "luxon";
import { monthParam, shiftMonth } from "@/domain/calendar";
import { type EconomyDay, type EconomyTotals, type Observation, buildObservations, economyBasis, totalsOf, withBasis } from "@/domain/economy";
import { compensationOre } from "@/domain/money";
import type { WorkCategory } from "@/domain/roles";
import { type ReportPeriod, daysInPeriod, monthPeriod, previousPeriod } from "@/domain/report-period";
import { comparisonRange } from "@/domain/statistics";
import { can } from "@/domain/roles";
import { STOCKHOLM_TZ, dateStringToDbDate, dbDateToString, stockholmDateOf } from "@/domain/time";
import { type WorkEntryRow, listWorkEntries } from "@/modules/bollplockare/server/reports";
import type { DbClient } from "@/server/db-client";
import { ForbiddenError } from "@/server/errors";
import { getClosingsForPeriod } from "./closing-export";
import type { Actor } from "./daily-closing";

/**
 * Ekonomiöversikten: omsättning (dagsavslut) och lönekostnad (arbetstid × timlön) per dag, jämfört med perioden före,
 * en trend för tolv månader och regelbaserade slutsatser. Bara administratörer. Inköpspriser och vinst finns inte än.
 */
export type EconomyOverview = {
  period: ReportPeriod;
  /** Perioden som jämförs med: lika många förflutna dagar som den valda perioden (samma regel som Statistik). */
  previous: ReportPeriod;
  /** Sant när jämförelseperioden är kortare än en hel period (pågående period). */
  previousPartial: boolean;
  /** Omsättningen i alla tal nedan: utan moms när moms finns på alla avslut, annars inklusive. */
  basis: "NET" | "GROSS";
  /** Grunden för tolvmånadersdiagrammet (kan vara inklusive moms även när perioden är utan moms). */
  trendBasis: "NET" | "GROSS";
  days: EconomyDay[];
  current: EconomyTotals;
  prev: EconomyTotals;
  observations: Observation[];
  trend: { key: string; label: string; revenueOre: number; laborOre: number }[];
};

function assertAllowed(actor: Actor) {
  if (!can(actor.role, "dailyclosing:read:all") || !can(actor.role, "worktime:read:all")) throw new ForbiddenError("Endast Admin ser ekonomin.");
}

type LaborByDate = Map<string, { approved: number; preliminary: number }>;

/** Lön per arbetsdag ur redan hämtade rader: godkänd tid ger godkänd ersättning, annan avslutad tid räknas preliminärt (registrerad tid × timlön). */
function laborFromRows(rows: readonly WorkEntryRow[], from: string, to: string, category?: WorkCategory): LaborByDate {
  const out: LaborByDate = new Map();
  for (const r of rows) {
    if (r.workDate < from || r.workDate > to) continue;
    if (category && r.category !== category) continue;
    if (r.open || r.hourlyRateOre === null) continue;
    const d = out.get(r.workDate) ?? { approved: 0, preliminary: 0 };
    if (r.compensationOre !== null) d.approved += r.compensationOre;
    else if (r.registeredMinutes > 0) d.preliminary += compensationOre(r.registeredMinutes, r.hourlyRateOre);
    out.set(r.workDate, d);
  }
  return out;
}

/**
 * Läser lönetiden (tunga relationer) en gång per period och delar den: en begäran som ryms i en redan hämtad (eller pågående) period
 * återanvänder raderna i minnet. Skapa en per sidvisning, aldrig delad mellan användare. Resultaten är identiska med att läsa varje period för sig.
 */
export function createLaborLoader(db: DbClient, actor: Actor) {
  const windows: { from: string; to: string; rows: Promise<WorkEntryRow[]> }[] = [];
  const rowsFor = (from: string, to: string) => {
    const hit = windows.find((w) => w.from <= from && w.to >= to);
    if (hit) return hit.rows;
    const rows = listWorkEntries(db, actor, { from, to, status: "ALL" });
    windows.push({ from, to, rows });
    return rows;
  };
  return {
    /** Starta hämtningen av en period som flera beräkningar ryms i (anropa före de mindre). */
    prefetch(from: string, to: string) {
      void rowsFor(from, to).catch(() => undefined);
    },
    async byDate(from: string, to: string, category?: WorkCategory): Promise<LaborByDate> {
      return laborFromRows(await rowsFor(from, to), from, to, category);
    },
  };
}
export type LaborLoader = ReturnType<typeof createLaborLoader>;

/** Lön per arbetsdag: godkänd tid ger godkänd ersättning, annan avslutad tid räknas preliminärt (registrerad tid × timlön). */
export async function laborByDate(db: DbClient, actor: Actor, from: string, to: string, category?: WorkCategory, loader: LaborLoader = createLaborLoader(db, actor)): Promise<LaborByDate> {
  return loader.byDate(from, to, category);
}

async function daysOf(db: DbClient, actor: Actor, period: ReportPeriod, now: Date, loader: LaborLoader): Promise<EconomyDay[]> {
  const [closings, labor] = await Promise.all([getClosingsForPeriod(db, actor, period, now), laborByDate(db, actor, period.from, period.to, undefined, loader)]);
  return closings.days.map((d) => ({
    date: d.date,
    revenueOre: d.totalOre,
    vatOre: d.vatOre,
    approvedLaborOre: labor.get(d.date)?.approved ?? 0,
    preliminaryLaborOre: labor.get(d.date)?.preliminary ?? 0,
    missingClosing: d.missing,
  }));
}

const weekdayName = (date: string) => DateTime.fromISO(date, { zone: STOCKHOLM_TZ }).setLocale("sv").toFormat("cccc");

/** Tolv månader bakåt till och med periodens slutmånad: omsättning och lönekostnad per månad. */
async function trendOf(db: DbClient, actor: Actor, endYm: { year: number; month: number }, loader: LaborLoader) {
  const months = Array.from({ length: 12 }, (_, i) => shiftMonth(endYm, i - 11));
  const from = monthPeriod(months[0]).from;
  const to = monthPeriod(months[11]).to;
  const closings = await db.dailyClosing.findMany({
    where: { workDate: { gte: dateStringToDbDate(from), lte: dateStringToDbDate(to) } },
    select: { workDate: true, dayTotalOre: true, vatOre: true },
    orderBy: [{ workDate: "asc" }, { uploadedAt: "desc" }],
  });
  const perDay = new Map<string, { total: number; vat: number | null }>();
  for (const c of closings) {
    const d = dbDateToString(c.workDate);
    if (!perDay.has(d)) perDay.set(d, { total: c.dayTotalOre, vat: c.vatOre }); // senast inskickade gäller
  }
  const trendBasis: "NET" | "GROSS" = [...perDay.values()].every((v) => v.vat !== null) ? "NET" : "GROSS";
  const labor = await laborByDate(db, actor, from, to, undefined, loader);
  const trend = months.map((ym) => {
    const key = monthParam(ym);
    let revenueOre = 0;
    let laborOre = 0;
    for (const [d, v] of perDay) if (d.startsWith(key)) revenueOre += trendBasis === "NET" ? v.total - (v.vat ?? 0) : v.total;
    for (const [d, v] of labor) if (d.startsWith(key)) laborOre += v.approved + v.preliminary;
    const label = DateTime.fromObject({ ...ym, day: 1 }, { zone: STOCKHOLM_TZ }).setLocale("sv").toFormat("LLL yy").replace(".", "");
    return { key, label, revenueOre, laborOre };
  });
  return { trend, trendBasis };
}

export async function getEconomyOverview(db: DbClient, actor: Actor, period: ReportPeriod, now = new Date()): Promise<EconomyOverview> {
  assertAllowed(actor);
  const today = stockholmDateOf(now);
  // Samma jämförelse som Statistik: lika många förflutna dagar i perioden före (inte en hel förra månad mot en halv).
  const cmp = comparisonRange({ kind: period.kind === "week" ? "vecka" : period.kind === "month" ? "manad" : "eget", from: period.from, to: period.to, label: period.label }, today);
  const full = previousPeriod(period);
  const previous: ReportPeriod = cmp ? { kind: period.kind, from: cmp.from, to: cmp.to, label: cmp.label, key: `${cmp.from}_${cmp.to}` } : full;
  const previousPartial = daysInPeriod(previous) < daysInPeriod(full);
  // Lönetiden läses en gång: tolvmånadersperioden rymmer oftast både vald period och jämförelseperioden.
  const loader = createLaborLoader(db, actor);
  const endYm = { year: Number(period.to.slice(0, 4)), month: Number(period.to.slice(5, 7)) };
  loader.prefetch(monthPeriod(shiftMonth(endYm, -11)).from, monthPeriod(endYm).to);
  const [rawDays, rawPrevDays, trendData] = await Promise.all([daysOf(db, actor, period, now, loader), daysOf(db, actor, previous, now, loader), trendOf(db, actor, endYm, loader)]);
  const basis = economyBasis(rawDays, rawPrevDays);
  const days = withBasis(rawDays, basis);
  const prevDays = withBasis(rawPrevDays, basis);
  const current = totalsOf(days);
  const prev = totalsOf(prevDays);
  const base = previous.kind === "week" ? "veckan före" : previous.kind === "month" ? "månaden före" : "perioden före";
  return {
    period,
    previous,
    previousPartial,
    basis,
    trendBasis: trendData.trendBasis,
    days,
    current,
    prev,
    observations: buildObservations({ periodLabel: period.label, previousLabel: previousPartial ? `${base} (lika många dagar)` : base, days, current, previous: prev, weekdayName }),
    trend: trendData.trend,
  };
}
