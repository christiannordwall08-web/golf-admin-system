import { DateTime } from "luxon";
import {
  type Basis,
  DEFAULT_SEASON,
  type Division,
  type RankedDay,
  type Season,
  type SeriesPoint,
  type StatsCostRow,
  type StatsDay,
  type StatsRange,
  type Summary,
  bestAndWorstDays,
  buildSeries,
  chooseBasis,
  comparisonRange,
  elapsedDates,
  elapsedTo,
  isValidSeason,
  resolveStatsRange,
  summarize,
} from "@/domain/statistics";
import { can } from "@/domain/roles";
import { STOCKHOLM_TZ, dateStringToDbDate, dbDateToString, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { getClosingsForPeriod } from "./closing-export";
import type { Actor } from "./daily-closing";
import { type LaborLoader, createLaborLoader, laborByDate } from "./economy";

/**
 * Statistik för Admin: allt räknas vid varje sidvisning ur de riktiga dagsavsluten (senast inskickade per dag), arbetstiden och
 * kostnader som Admin registrerat. Det finns ingen sparad kopia av några siffror, så ett nytt eller korrigerat dagsavslut syns
 * direkt och inget kan räknas två gånger. Beräkningsreglerna står i src/domain/statistics.ts.
 */
function assertRead(actor: Actor) {
  if (!can(actor.role, "statistics:read") || !can(actor.role, "dailyclosing:read:all") || !can(actor.role, "worktime:read:all")) throw new ForbiddenError("Endast Admin ser statistiken.");
}
function assertManage(actor: Actor) {
  if (!can(actor.role, "statistics:manage")) throw new ForbiddenError("Endast Admin hanterar statistikens kostnader.");
}

export async function getSeason(db: DbClient): Promise<{ season: Season; custom: boolean }> {
  const row = await db.statisticsSetting.findUnique({ where: { id: "default" } });
  if (!row) return { season: DEFAULT_SEASON, custom: false };
  return { season: { startMonth: row.seasonStartMonth, startDay: row.seasonStartDay, endMonth: row.seasonEndMonth, endDay: row.seasonEndDay }, custom: true };
}

export type DayRow = {
  date: string;
  weekday: string;
  status: "OK" | "MISSING" | "NONE";
  totalOre: number | null;
  shopOre: number | null;
  rangeOre: number | null;
  vatOre: number | null;
  /** Antal inskickade avslut för dagen (fler än ett = korrigerat). */
  submissions: number;
};

export type CostEntry = { id: string; month: string; category: Division; kind: "PURCHASES" | "OTHER"; amountOre: number; note: string | null; createdAt: string };

export type StatisticsView = {
  range: StatsRange;
  today: string;
  /** Hela perioden finns inte än: dagar efter idag räknas inte. Null om hela perioden ligger i framtiden. */
  elapsedTo: string | null;
  comparison: { from: string; to: string; label: string } | null;
  basis: Basis;
  current: Summary;
  previous: Summary | null;
  series: SeriesPoint[];
  best: RankedDay[];
  worst: RankedDay[];
  dayRows: DayRow[];
  costs: CostEntry[];
  season: Season;
  seasonIsCustom: boolean;
  /** Jämförelse med förra säsongen finns bara när det finns dagsavslut i förra säsongen. */
  previousHasData: boolean;
};

async function loadDays(db: DbClient, actor: Actor, from: string, to: string, today: string, now: Date, loader: LaborLoader) {
  const dates = elapsedDates({ from, to }, today);
  if (dates.length === 0) return { days: [] as StatsDay[], rows: [] as DayRow[], months: [] as string[] };
  const end = dates[dates.length - 1];
  const [closings, laborShop, laborRange] = await Promise.all([
    getClosingsForPeriod(db, actor, { kind: "custom", from, to: end, label: "", key: `${from}_${end}` }, now),
    laborByDate(db, actor, from, end, "GOLFSHOP", loader),
    laborByDate(db, actor, from, end, "BOLLPLOCKARE", loader),
  ]);
  const sumLabor = (m: Map<string, { approved: number; preliminary: number }>, d: string) => (m.get(d)?.approved ?? 0) + (m.get(d)?.preliminary ?? 0);
  const days: StatsDay[] = closings.days.map((d) => ({
    date: d.date,
    closed: d.totalOre !== null,
    missing: d.missing,
    totalOre: d.totalOre,
    shopOre: d.shopOre,
    rangeOre: d.rangeOre,
    vatOre: d.vatOre,
    laborShopOre: sumLabor(laborShop, d.date),
    laborRangeOre: sumLabor(laborRange, d.date),
  }));
  const weekday = (date: string) => DateTime.fromISO(date, { zone: STOCKHOLM_TZ }).setLocale("sv").toFormat("ccc").replace(".", "");
  const rows: DayRow[] = closings.days.map((d) => ({
    date: d.date,
    weekday: weekday(d.date),
    status: d.totalOre !== null ? "OK" : d.missing ? "MISSING" : "NONE",
    totalOre: d.totalOre,
    shopOre: d.shopOre,
    rangeOre: d.rangeOre,
    vatOre: d.vatOre,
    submissions: d.closings,
  }));
  return { days, rows, months: [...new Set(dates.map((d) => d.slice(0, 7)))] };
}

async function loadCosts(db: DbClient, months: readonly string[]) {
  if (months.length === 0) return [];
  const rows = await db.operatingCost.findMany({
    where: { voidedAt: null, month: { in: months.map((m) => dateStringToDbDate(`${m}-01`)) } },
    orderBy: [{ month: "asc" }, { createdAt: "asc" }],
  });
  return rows.map((r) => ({ id: r.id, month: dbDateToString(r.month).slice(0, 7), category: r.category as Division, kind: r.kind, amountOre: r.amountOre, note: r.note, createdAt: r.createdAt.toISOString() }));
}

export async function getStatistics(db: DbClient, actor: Actor, input: { p?: string | null; fran?: string | null; till?: string | null }, now = new Date()): Promise<StatisticsView> {
  assertRead(actor);
  const today = stockholmDateOf(now);
  const { season, custom } = await getSeason(db);
  const range = resolveStatsRange(input, today, season);
  const cmp = comparisonRange(range, today);

  const loader = createLaborLoader(db, actor); // lönetiden läses en gång per period och delas av Golfshop och Bollplockare
  const [cur, prev] = await Promise.all([loadDays(db, actor, range.from, range.to, today, now, loader), cmp ? loadDays(db, actor, cmp.from, cmp.to, today, now, loader) : null]);
  const costEntries = await loadCosts(db, [...new Set([...cur.months, ...(prev?.months ?? [])])]);
  const costRows: StatsCostRow[] = costEntries.map((c) => ({ month: c.month, category: c.category, amountOre: c.amountOre }));

  const end = elapsedTo(range, today);
  const current = summarize(cur.days, costRows, range.from, end ?? range.from);
  const previous = cmp && prev && prev.days.length > 0 ? summarize(prev.days, costRows, cmp.from, cmp.to) : null;
  const basis = chooseBasis(current, previous);
  const series = buildSeries({ days: cur.days, costs: costRows, basis }, {
    total: current.profit.state === "ok",
    shop: current.shop.profit.state === "ok",
    range: current.range.profit.state === "ok",
  });
  const { best, worst } = bestAndWorstDays(cur.days, basis);
  return {
    range,
    today,
    elapsedTo: end,
    comparison: cmp,
    basis,
    current,
    previous,
    series,
    best,
    worst,
    dayRows: cur.rows.slice().reverse(),
    costs: costEntries.filter((c) => cur.months.includes(c.month)),
    season,
    seasonIsCustom: custom,
    previousHasData: !!previous && previous.closingDays > 0,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Kostnader och säsong (Admin)
// ---------------------------------------------------------------------------------------------------------------------

export const MAX_COST_ORE = 1_000_000_000_00; // 1 miljard kr: skydd mot felskrivning

/** Registrerar en kostnad (exklusive moms) för en månad och verksamhetsdel. 0 kr är tillåtet och betyder "inga kostnader". */
export async function addOperatingCost(
  db: PrismaClient,
  actor: Actor,
  input: { month: string; category: Division; kind: "PURCHASES" | "OTHER"; amountOre: number; note?: string | null; now?: Date },
): Promise<{ id: string }> {
  assertManage(actor);
  const now = input.now ?? new Date();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) throw new ValidationError("Välj en giltig månad.");
  if (input.month > stockholmDateOf(now).slice(0, 7)) throw new ValidationError("Kostnader kan registreras för innevarande och tidigare månader, inte framåt i tiden.");
  if (!Number.isSafeInteger(input.amountOre) || input.amountOre < 0 || input.amountOre > MAX_COST_ORE) throw new ValidationError("Beloppet är ogiltigt.");
  const note = input.note?.trim() || null;
  if (note && note.length > 200) throw new ValidationError("Anteckningen får vara högst 200 tecken.");
  return db.$transaction(async (tx) => {
    const row = await tx.operatingCost.create({
      data: { month: dateStringToDbDate(`${input.month}-01`), category: input.category, kind: input.kind, amountOre: input.amountOre, note, createdById: actor.id, createdAt: now },
    });
    await writeAudit(tx, { actorId: actor.id, action: "OPERATING_COST_ADDED", entityType: "OperatingCost", entityId: row.id, after: { month: input.month, category: input.category, kind: input.kind, amountOre: input.amountOre } });
    return { id: row.id };
  });
}

/** Stryker en kostnadsrad (den raderas aldrig). Ersätt den med en ny rad om beloppet var fel. */
export async function voidOperatingCost(db: PrismaClient, actor: Actor, id: string, now = new Date()): Promise<void> {
  assertManage(actor);
  await db.$transaction(async (tx) => {
    const row = await tx.operatingCost.findUnique({ where: { id } });
    if (!row || row.voidedAt) throw new NotFoundError("Kostnadsraden finns inte.");
    await tx.operatingCost.update({ where: { id }, data: { voidedAt: now, voidedById: actor.id } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: "OPERATING_COST_VOIDED",
      entityType: "OperatingCost",
      entityId: id,
      before: { month: dbDateToString(row.month).slice(0, 7), category: row.category, kind: row.kind, amountOre: row.amountOre },
    });
  });
}

export async function saveSeason(db: PrismaClient, actor: Actor, season: Season): Promise<void> {
  assertManage(actor);
  if (!isValidSeason(season)) throw new ValidationError("Säsongens datum är ogiltiga.");
  await db.$transaction(async (tx) => {
    const before = await getSeason(tx);
    await tx.statisticsSetting.upsert({
      where: { id: "default" },
      create: { id: "default", seasonStartMonth: season.startMonth, seasonStartDay: season.startDay, seasonEndMonth: season.endMonth, seasonEndDay: season.endDay, updatedById: actor.id },
      update: { seasonStartMonth: season.startMonth, seasonStartDay: season.startDay, seasonEndMonth: season.endMonth, seasonEndDay: season.endDay, updatedById: actor.id },
    });
    await writeAudit(tx, { actorId: actor.id, action: "STATISTICS_SEASON_CHANGED", entityType: "StatisticsSetting", entityId: "default", before: before.season, after: season });
  });
}
