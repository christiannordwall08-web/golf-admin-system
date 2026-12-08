import { DateTime } from "luxon";
import { monthParam, shiftMonth } from "@/domain/calendar";
import { type EconomyDay, type EconomyTotals, type Observation, buildObservations, totalsOf } from "@/domain/economy";
import { compensationOre } from "@/domain/money";
import type { WorkCategory } from "@/domain/roles";
import { type ReportPeriod, monthPeriod, previousPeriod } from "@/domain/report-period";
import { can } from "@/domain/roles";
import { STOCKHOLM_TZ, dateStringToDbDate, dbDateToString } from "@/domain/time";
import { listWorkEntries } from "@/modules/bollplockare/server/reports";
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
  previous: ReportPeriod;
  days: EconomyDay[];
  current: EconomyTotals;
  prev: EconomyTotals;
  observations: Observation[];
  trend: { key: string; label: string; revenueOre: number; laborOre: number }[];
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

async function daysOf(db: DbClient, actor: Actor, period: ReportPeriod, now: Date): Promise<EconomyDay[]> {
  const [closings, labor] = await Promise.all([getClosingsForPeriod(db, actor, period, now), laborByDate(db, actor, period.from, period.to)]);
  return closings.days.map((d) => ({
    date: d.date,
    revenueOre: d.totalOre,
    approvedLaborOre: labor.get(d.date)?.approved ?? 0,
    preliminaryLaborOre: labor.get(d.date)?.preliminary ?? 0,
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
  const labor = await laborByDate(db, actor, from, to);
  return months.map((ym) => {
    const key = monthParam(ym);
    let revenueOre = 0;
    let laborOre = 0;
    for (const [d, v] of perDay) if (d.startsWith(key)) revenueOre += v;
    for (const [d, v] of labor) if (d.startsWith(key)) laborOre += v.approved + v.preliminary;
    const label = DateTime.fromObject({ ...ym, day: 1 }, { zone: STOCKHOLM_TZ }).setLocale("sv").toFormat("LLL yy").replace(".", "");
    return { key, label, revenueOre, laborOre };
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
  return {
    period,
    previous,
    days,
    current,
    prev,
    observations: buildObservations({ periodLabel: period.label, previousLabel: previous.kind === "week" ? "veckan före" : previous.kind === "month" ? "månaden före" : "perioden före", days, current, previous: prev, weekdayName }),
    trend,
  };
}
