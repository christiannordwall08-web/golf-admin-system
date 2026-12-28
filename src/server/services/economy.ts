import { DateTime } from "luxon";
import { monthParam, shiftMonth } from "@/domain/calendar";
import { type EconomyDay, type EconomyTotals, type Observation, buildObservations, comparableDays, plannedShiftCostOre, totalsOf } from "@/domain/economy";
import { compensationOre } from "@/domain/money";
import { resolveRateForDate } from "@/domain/pay-rates";
import type { WorkCategory } from "@/domain/roles";
import { type ReportPeriod, monthPeriod, previousPeriod } from "@/domain/report-period";
import { can } from "@/domain/roles";
import { STOCKHOLM_TZ, addDaysToDateString, dateStringToDbDate, dbDateToString, minutesBetween, stockholmDateOf } from "@/domain/time";
import { listWorkEntries } from "@/modules/bollplockare/server/reports";
import type { DbClient } from "@/server/db-client";
import { ForbiddenError } from "@/server/errors";
import { toRatePeriods } from "@/server/queries/mappers";
import { getClosingsForPeriod } from "./closing-export";
import type { Actor } from "./daily-closing";
import { getTimeRules } from "./time-rules";

/**
 * Ekonomiöversikten: omsättning (dagsavslut) och lönekostnad (arbetstid × timlön) per dag, jämfört med perioden före,
 * en trend för tolv månader och regelbaserade slutsatser. Bara administratörer. Inköpspriser och vinst finns inte än.
 */
export type EconomyOverview = {
  period: ReportPeriod;
  previous: ReportPeriod;
  days: EconomyDay[];
  current: EconomyTotals;
  /** Hela perioden före. */
  prev: EconomyTotals;
  /**
   * Det som jämförs. Pågående period: dagarna som gått jämförs med lika många dagar i början av perioden före.
   * Null när perioden just börjat (inget att jämföra än).
   */
  comparison: { label: string; partial: boolean; days: number | null; current: EconomyTotals; previous: EconomyTotals } | null;
  observations: Observation[];
  /** laborOre = registrerad tid; plannedLaborOre = prognos enligt schemat för pass som inte registrerats än. */
  trend: { key: string; label: string; revenueOre: number; laborOre: number; plannedLaborOre: number }[];
};

function assertAllowed(actor: Actor) {
  if (!can(actor.role, "dailyclosing:read:all") || !can(actor.role, "worktime:read:all")) throw new ForbiddenError("Endast Admin ser ekonomin.");
}

/** Lön per arbetsdag: godkänd tid ger godkänd ersättning, annan avslutad tid räknas preliminärt (registrerad tid × timlön). */
export async function laborByDate(db: DbClient, actor: Actor, from: string, to: string, category?: WorkCategory): Promise<Map<string, { approved: number; preliminary: number }>> {
  const rows = await listWorkEntries(db, actor, { from, to, status: "ALL", ...(category ? { category } : {}) });
  const out = new Map<string, { approved: number; preliminary: number }>();
  for (const r of rows) {
    if (r.open || r.hourlyRateOre === null) continue;
    const d = out.get(r.workDate) ?? { approved: 0, preliminary: 0 };
    if (r.compensationOre !== null) d.approved += r.compensationOre;
    else if (r.registeredMinutes > 0) d.preliminary += compensationOre(r.registeredMinutes, r.hourlyRateOre);
    out.set(r.workDate, d);
  }
  return out;
}

/**
 * PROGNOS per dag: publicerade golfshoppass (fasta tider) för anställda med timlön som inte har någon registrerad tid än,
 * räknade som schemat × timlön minus obetald rast (samma urval och regel som när tiden registreras, payroll.ts).
 * Golfshopens tid registreras i efterhand, så utan detta visar en pågående månad lönekostnad 0 kr.
 */
async function plannedLaborByDate(db: DbClient, from: string, to: string): Promise<Map<string, number>> {
  const [shifts, rules] = await Promise.all([
    db.shift.findMany({
      where: {
        category: "GOLFSHOP",
        openEnded: false,
        publicationStatus: "PUBLISHED",
        cancelledAt: null,
        workStatus: { notIn: ["CANCELLED", "ABSENT"] },
        localDate: { gte: dateStringToDbDate(from), lte: dateStringToDbDate(to) },
        workTimeEntry: null,
        assignedEmployee: { hourlyPaid: true },
      },
      select: { localDate: true, startsAt: true, endsAt: true, assignedEmployee: { select: { payRates: true } } },
    }),
    getTimeRules(db),
  ]);
  const out = new Map<string, number>();
  for (const s of shifts) {
    const date = dbDateToString(s.localDate);
    const rate = resolveRateForDate(toRatePeriods(s.assignedEmployee.payRates), date);
    if (!rate) continue;
    out.set(date, (out.get(date) ?? 0) + plannedShiftCostOre(minutesBetween(s.startsAt, s.endsAt), rate.hourlyRateOre, rules));
  }
  return out;
}

async function daysOf(db: DbClient, actor: Actor, period: ReportPeriod, now: Date): Promise<EconomyDay[]> {
  const [closings, labor, planned] = await Promise.all([
    getClosingsForPeriod(db, actor, period, now),
    laborByDate(db, actor, period.from, period.to),
    plannedLaborByDate(db, period.from, period.to),
  ]);
  return closings.days.map((d) => ({
    date: d.date,
    revenueOre: d.totalOre,
    approvedLaborOre: labor.get(d.date)?.approved ?? 0,
    preliminaryLaborOre: labor.get(d.date)?.preliminary ?? 0,
    plannedLaborOre: planned.get(d.date) ?? 0,
    missingClosing: d.missing,
  }));
}

const weekdayName = (date: string) => DateTime.fromISO(date, { zone: STOCKHOLM_TZ }).setLocale("sv").toFormat("cccc");

/** Tolv månader bakåt till och med periodens slutmånad: omsättning och lönekostnad per månad. */
async function trendOf(db: DbClient, actor: Actor, endYm: { year: number; month: number }) {
  const months = Array.from({ length: 12 }, (_, i) => shiftMonth(endYm, i - 11));
  const from = monthPeriod(months[0]).from;
  const to = monthPeriod(months[11]).to;
  const closings = await db.dailyClosing.findMany({
    where: { workDate: { gte: dateStringToDbDate(from), lte: dateStringToDbDate(to) } },
    select: { workDate: true, dayTotalOre: true },
    orderBy: [{ workDate: "asc" }, { uploadedAt: "desc" }],
  });
  const perDay = new Map<string, number>();
  for (const c of closings) {
    const d = dbDateToString(c.workDate);
    if (!perDay.has(d)) perDay.set(d, c.dayTotalOre); // senast inskickade gäller
  }
  const [labor, planned] = await Promise.all([laborByDate(db, actor, from, to), plannedLaborByDate(db, from, to)]);
  return months.map((ym) => {
    const key = monthParam(ym);
    let revenueOre = 0;
    let laborOre = 0;
    let plannedLaborOre = 0;
    for (const [d, v] of perDay) if (d.startsWith(key)) revenueOre += v;
    for (const [d, v] of labor) if (d.startsWith(key)) laborOre += v.approved + v.preliminary;
    for (const [d, v] of planned) if (d.startsWith(key)) plannedLaborOre += v;
    const label = DateTime.fromObject({ ...ym, day: 1 }, { zone: STOCKHOLM_TZ }).setLocale("sv").toFormat("LLL yy").replace(".", "");
    return { key, label, revenueOre, laborOre, plannedLaborOre };
  });
}

export async function getEconomyOverview(db: DbClient, actor: Actor, period: ReportPeriod, now = new Date()): Promise<EconomyOverview> {
  assertAllowed(actor);
  const previous = previousPeriod(period);
  const [days, prevDays, trend] = await Promise.all([
    daysOf(db, actor, period, now),
    daysOf(db, actor, previous, now),
    trendOf(db, actor, { year: Number(period.to.slice(0, 4)), month: Number(period.to.slice(5, 7)) }),
  ]);
  const current = totalsOf(days);
  const prev = totalsOf(prevDays);
  const previousWord = previous.kind === "week" ? "veckan före" : previous.kind === "month" ? "månaden före" : "perioden före";

  // En pågående period jämförs med lika många dagar i början av perioden före (1–7 dec mot 1–7 nov), aldrig med en hel period.
  const today = stockholmDateOf(now);
  const n = comparableDays(period, today, days.some((d) => d.date === today && d.revenueOre !== null));
  let comparison: EconomyOverview["comparison"];
  if (n === null) comparison = { label: previousWord, partial: false, days: null, current, previous: prev };
  else if (n === 0) comparison = null;
  else {
    const prevTo = addDaysToDateString(previous.from, Math.min(n, prevDays.length) - 1);
    comparison = {
      label: `samma ${n} ${n === 1 ? "dag" : "dagar"} ${previousWord} (${previous.from}${n > 1 ? ` – ${prevTo}` : ""})`,
      partial: true,
      days: n,
      current: totalsOf(days.slice(0, n)),
      previous: totalsOf(prevDays.slice(0, n)),
    };
  }

  return {
    period,
    previous,
    days,
    current,
    prev,
    comparison,
    observations: buildObservations({
      periodLabel: period.label,
      previousLabel: comparison?.label ?? previousWord,
      days,
      current,
      previous: comparison?.previous ?? prev,
      comparedCurrent: comparison?.current,
      noComparisonYet: comparison === null,
      weekdayName,
    }),
    trend,
  };
}
