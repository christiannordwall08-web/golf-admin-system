import { DateTime } from "luxon";
import { laborShare } from "./economy";
import { daysInPeriod, datesInPeriod, monthPeriod, weekPeriod } from "./report-period";
import { STOCKHOLM_TZ, addDaysToDateString } from "./time";

/**
 * Statistik: ren beräkningslogik utan databas. All data kommer ur dagsavsluten (summa, uppdelning golfshop/range, moms), arbetstiden
 * (lönekostnad per verksamhetsdel) och kostnader som Admin registrerat. Allt är heltal i ören.
 *
 * Regler som styr siffrorna:
 *  - Dagens summa är det senast inskickade avslutet per dag (kvittot visar hela dagen hittills). Se closing-export.ts.
 *  - Omsättning visas UTAN moms när moms finns angiven på alla avslut i perioden (och i jämförelseperioden), annars INKLUSIVE moms och märkt så.
 *  - Vinst = omsättning utan moms minus lönekostnad (timlön) minus registrerade kostnader. Saknas något som krävs räknas ingen vinst:
 *    resultatet blir `unknown` med skälen, aldrig en gissning. Kostnader per månad fördelas lika per kalenderdag.
 *  - En pågående period jämförs med lika många dagar i perioden före (inte med en hel period).
 */
export type Division = "GOLFSHOP" | "BOLLPLOCKARE";
export const DIVISION_LABEL: Record<Division, string> = { GOLFSHOP: "Golfshoppen", BOLLPLOCKARE: "Rangen" };

export type StatsPeriodKind = "idag" | "vecka" | "manad" | "sasong" | "eget";
export const STATS_PERIOD_KINDS: readonly StatsPeriodKind[] = ["idag", "vecka", "manad", "sasong", "eget"];
export const STATS_PERIOD_LABEL: Record<StatsPeriodKind, string> = { idag: "Idag", vecka: "Denna vecka", manad: "Denna månad", sasong: "Denna säsong", eget: "Eget intervall" };

/** Längsta egna intervall. */
export const MAX_STATS_DAYS = 366;

export type Season = { startMonth: number; startDay: number; endMonth: number; endDay: number };
/** Förval tills Admin ställt in något annat: 1 april till 31 oktober. */
export const DEFAULT_SEASON: Season = { startMonth: 4, startDay: 1, endMonth: 10, endDay: 31 };

/** `problem` finns när ett eget intervall var ogiltigt: sidan visar då meddelandet och ett förval i stället för att gå sönder. */
export type StatsRange = { kind: StatsPeriodKind; from: string; to: string; label: string; problem?: string };

/** Tidigaste datum ett eget intervall får börja på (skydd mot orimliga år i adressen). */
export const MIN_STATS_DATE = "2000-01-01";

const pad = (n: number) => String(n).padStart(2, "0");
const isRealDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && DateTime.fromISO(d, { zone: STOCKHOLM_TZ }).isValid;
const svDate = (d: string) => DateTime.fromISO(d, { zone: STOCKHOLM_TZ }).setLocale("sv").toFormat("d LLL yyyy").replace(".", "");

export function isValidSeason(s: Season): boolean {
  const ok = (m: number, d: number) => Number.isInteger(m) && Number.isInteger(d) && m >= 1 && m <= 12 && d >= 1 && d <= DateTime.fromObject({ year: 2024, month: m }).daysInMonth!;
  return ok(s.startMonth, s.startDay) && ok(s.endMonth, s.endDay);
}

/** Säsongen som börjar i `year` (kan sluta nästa år om den slutar före starten, t.ex. november–mars). */
export function seasonOfYear(year: number, s: Season): { from: string; to: string } {
  const from = `${year}-${pad(s.startMonth)}-${pad(s.startDay)}`;
  const endYear = s.endMonth * 100 + s.endDay >= s.startMonth * 100 + s.startDay ? year : year + 1;
  return { from, to: `${endYear}-${pad(s.endMonth)}-${pad(s.endDay)}` };
}

/** Pågående säsong, annars den senast avslutade (utanför säsong visas alltså förra säsongen). */
export function currentSeason(today: string, s: Season): { from: string; to: string } {
  const y = Number(today.slice(0, 4));
  for (const year of [y, y - 1, y - 2]) {
    const c = seasonOfYear(year, s);
    if (c.from <= today) return c; // den senaste säsong som har börjat (pågående eller avslutad)
  }
  return seasonOfYear(y - 1, s);
}

function seasonLabel(from: string, to: string): string {
  return from.slice(0, 4) === to.slice(0, 4) ? `Säsongen ${from.slice(0, 4)}` : `Säsongen ${from.slice(0, 4)}/${to.slice(2, 4)}`;
}

/** Läser vald period. Ogiltigt eller saknat ger "Denna månad", så sidan aldrig går sönder av en felskriven adress. */
export function resolveStatsRange(input: { p?: string | null; fran?: string | null; till?: string | null }, today: string, season: Season = DEFAULT_SEASON): StatsRange {
  const kind = (STATS_PERIOD_KINDS as readonly string[]).includes(input.p ?? "") ? (input.p as StatsPeriodKind) : "manad";
  if (kind === "idag") return { kind, from: today, to: today, label: `Idag, ${svDate(today)}` };
  if (kind === "vecka") {
    const w = weekPeriod(today);
    return { kind, from: w.from, to: w.to, label: w.label };
  }
  if (kind === "sasong") {
    const c = currentSeason(today, isValidSeason(season) ? season : DEFAULT_SEASON);
    return { kind, from: c.from, to: c.to, label: seasonLabel(c.from, c.to) };
  }
  if (kind === "eget") {
    const { fran, till } = input;
    // Förval när inga datum valts än: förra hela månaden. Fliken ska alltid visa Från/Till.
    const prev = monthPeriod({ year: Number(addDaysToDateString(`${today.slice(0, 7)}-01`, -1).slice(0, 4)), month: Number(addDaysToDateString(`${today.slice(0, 7)}-01`, -1).slice(5, 7)) });
    const fallback = (problem?: string): StatsRange => ({ kind, from: prev.from, to: prev.to, label: `${svDate(prev.from)} – ${svDate(prev.to)}`, ...(problem ? { problem } : {}) });
    if (!fran && !till) return fallback();
    if (!fran || !till) return fallback("Fyll i både Från och Till.");
    if (!isRealDate(fran) || !isRealDate(till)) return fallback("Datumet är inte giltigt. Välj datum i kalendern.");
    if (fran < MIN_STATS_DATE || till < MIN_STATS_DATE) return fallback("Datumet ligger för långt bak i tiden.");
    if (till > today) return fallback("Till-datumet kan inte ligga i framtiden. Välj ett datum till och med idag.");
    if (fran > till) return fallback("Från-datumet måste vara samma dag som Till eller tidigare.");
    if (daysInPeriod({ from: fran, to: till }) > MAX_STATS_DAYS) return fallback(`Intervallet är för långt. Välj högst ${MAX_STATS_DAYS} dagar.`);
    return { kind, from: fran, to: till, label: `${svDate(fran)} – ${svDate(till)}` };
  }
  const m = monthPeriod({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) });
  return { kind: "manad", from: m.from, to: m.to, label: m.label };
}

/** Sista dag som har hänt: en pågående period räknas bara till och med idag. Null om perioden ligger helt i framtiden. */
export function elapsedTo(range: { from: string; to: string }, today: string): string | null {
  const to = range.to < today ? range.to : today;
  return to < range.from ? null : to;
}

/** Jämförelseperioden: lika många dagar som hunnit gå av vald period. Null om inget hunnit gå. */
export function comparisonRange(range: StatsRange, today: string): { from: string; to: string; label: string } | null {
  const end = elapsedTo(range, today);
  if (!end) return null;
  const elapsed = daysInPeriod({ from: range.from, to: end });
  if (range.kind === "idag") {
    const d = addDaysToDateString(range.from, -7);
    return { from: d, to: d, label: `Samma veckodag förra veckan (${svDate(d)})` };
  }
  if (range.kind === "vecka") {
    const from = addDaysToDateString(range.from, -7);
    return { from, to: addDaysToDateString(from, elapsed - 1), label: "Föregående vecka" };
  }
  if (range.kind === "manad") {
    const prev = monthPeriod({ year: Number(addDaysToDateString(range.from, -1).slice(0, 4)), month: Number(addDaysToDateString(range.from, -1).slice(5, 7)) });
    const to = addDaysToDateString(prev.from, Math.min(elapsed, daysInPeriod(prev)) - 1);
    return { from: prev.from, to, label: "Föregående månad" };
  }
  if (range.kind === "sasong") {
    const s = { from: `${Number(range.from.slice(0, 4)) - 1}${range.from.slice(4)}`, to: `${Number(range.to.slice(0, 4)) - 1}${range.to.slice(4)}` };
    return { from: s.from, to: addDaysToDateString(s.from, Math.min(elapsed, daysInPeriod(s)) - 1), label: "Föregående säsong" };
  }
  const len = daysInPeriod(range);
  const to = addDaysToDateString(range.from, -1);
  return { from: addDaysToDateString(to, -(len - 1)), to, label: "Perioden före" };
}

// ---------------------------------------------------------------------------------------------------------------------
// Indata per dag och kostnadsrader
// ---------------------------------------------------------------------------------------------------------------------

export type StatsDay = {
  date: string;
  /** Det finns ett dagsavslut. */
  closed: boolean;
  /** Passerad dag med publicerade golfshoppass men utan dagsavslut. */
  missing: boolean;
  /** Dagens summa inklusive moms. Null utan avslut. */
  totalOre: number | null;
  /** Uppdelning (inklusive moms). Null om avslutet saknar uppdelning. */
  shopOre: number | null;
  rangeOre: number | null;
  vatOre: number | null;
  /** Lönekostnad (godkänd + preliminär timlön) per verksamhetsdel. */
  laborShopOre: number;
  laborRangeOre: number;
};

export type StatsCostRow = { month: string; category: Division; amountOre: number };

const dim = (month: string) => DateTime.fromISO(`${month}-01`, { zone: STOCKHOLM_TZ }).daysInMonth!;

/** Månadens kostnad per dag: lika stora delar, resten i ören läggs på de första dagarna, så att en hel månad summerar exakt. */
export function dailyCost(month: string, amountOre: number, date: string): number {
  const n = dim(month);
  const base = Math.floor(amountOre / n);
  const rest = amountOre - base * n;
  return base + (Number(date.slice(8)) - 1 < rest ? 1 : 0);
}

// ---------------------------------------------------------------------------------------------------------------------
// Summering
// ---------------------------------------------------------------------------------------------------------------------

export type Basis = "NET" | "GROSS";

export type Profit = { state: "ok"; ore: number } | { state: "unknown"; reasons: string[] };

export type DivisionSummary = { revenueOre: number | null; laborOre: number; costOre: number; profit: Profit };

export type Summary = {
  from: string;
  to: string;
  days: number;
  closingDays: number;
  missingDays: string[];
  /** Alla avslut i perioden har uppdelning golfshop/range. */
  splitComplete: boolean;
  /** Alla avslut i perioden har moms angiven. */
  vatComplete: boolean;
  grossOre: number;
  netOre: number | null;
  shopGrossOre: number;
  rangeGrossOre: number;
  laborOre: number;
  costOre: number;
  /** Månader i perioden där kostnader saknas för någon verksamhetsdel. */
  monthsMissingCosts: { month: string; category: Division }[];
  profit: Profit;
  shop: DivisionSummary;
  range: DivisionSummary;
};

const monthsOf = (dates: readonly string[]) => [...new Set(dates.map((d) => d.slice(0, 7)))];

/**
 * Summerar dagar och kostnader för en period. `days` ska innehålla exakt periodens dagar som hunnit gå.
 * `costs` är alla ostrukna kostnadsrader för månaderna i perioden.
 */
export function summarize(days: readonly StatsDay[], costs: readonly StatsCostRow[], from: string, to: string): Summary {
  const closed = days.filter((d) => d.closed);
  const splitComplete = closed.every((d) => d.shopOre !== null && d.rangeOre !== null);
  const vatComplete = closed.every((d) => d.vatOre !== null);
  const grossOre = closed.reduce((n, d) => n + (d.totalOre ?? 0), 0);
  const vatOre = closed.reduce((n, d) => n + (d.vatOre ?? 0), 0);
  const shopGrossOre = closed.reduce((n, d) => n + (d.shopOre ?? 0), 0);
  const rangeGrossOre = closed.reduce((n, d) => n + (d.rangeOre ?? 0), 0);
  const missingDays = days.filter((d) => d.missing).map((d) => d.date);
  const laborShop = days.reduce((n, d) => n + d.laborShopOre, 0);
  const laborRange = days.reduce((n, d) => n + d.laborRangeOre, 0);

  const months = monthsOf(days.map((d) => d.date));
  const costOf = (cat: Division) => {
    let sum = 0;
    for (const m of months) {
      const rows = costs.filter((c) => c.month === m && c.category === cat);
      const total = rows.reduce((n, c) => n + c.amountOre, 0);
      for (const d of days) if (d.date.startsWith(m)) sum += dailyCost(m, total, d.date);
    }
    return sum;
  };
  const monthsMissingCosts: Summary["monthsMissingCosts"] = [];
  for (const m of months) for (const cat of ["GOLFSHOP", "BOLLPLOCKARE"] as const) if (!costs.some((c) => c.month === m && c.category === cat)) monthsMissingCosts.push({ month: m, category: cat });
  const costShop = costOf("GOLFSHOP");
  const costRange = costOf("BOLLPLOCKARE");

  const common: string[] = [];
  if (closed.length === 0) common.push("Inga dagsavslut i perioden");
  if (!vatComplete) common.push("Moms saknas på dagsavslut");
  if (missingDays.length > 0) common.push(`${missingDays.length} dagsavslut saknas`);
  const netOre = vatComplete ? grossOre - vatOre : null;

  const profitOf = (revenueNet: number | null, labor: number, cost: number, extra: string[]): Profit => {
    const reasons = [...common, ...extra];
    if (revenueNet === null && !reasons.includes("Moms saknas på dagsavslut")) reasons.push("Moms saknas på dagsavslut");
    return reasons.length > 0 || revenueNet === null ? { state: "unknown", reasons: [...new Set(reasons)] } : { state: "ok", ore: revenueNet - labor - cost };
  };
  const costReasons = (cat?: Division) => {
    const n = new Set(monthsMissingCosts.filter((m) => !cat || m.category === cat).map((m) => m.month)).size;
    return n > 0 ? [`Kostnader saknas för ${n} ${n === 1 ? "månad" : "månader"}`] : [];
  };

  // Uppdelade intäkter utan moms: momsen fördelas på verksamhetsdel i proportion till försäljningen (kvittot anger bara total moms).
  const shareNet = (gross: number) => (netOre === null || grossOre === 0 ? null : Math.round((gross * netOre) / grossOre));
  const shopNet = splitComplete ? shareNet(shopGrossOre) : null;
  const rangeNet = splitComplete ? shareNet(rangeGrossOre) : null;
  const splitReason = splitComplete ? [] : ["Uppdelning golfshop/range saknas på dagsavslut"];

  return {
    from,
    to,
    days: days.length,
    closingDays: closed.length,
    missingDays,
    splitComplete,
    vatComplete,
    grossOre,
    netOre,
    shopGrossOre,
    rangeGrossOre,
    laborOre: laborShop + laborRange,
    costOre: costShop + costRange,
    monthsMissingCosts,
    profit: profitOf(netOre, laborShop + laborRange, costShop + costRange, costReasons()),
    shop: { revenueOre: splitComplete ? shopGrossOre : null, laborOre: laborShop, costOre: costShop, profit: profitOf(shopNet, laborShop, costShop, [...splitReason, ...costReasons("GOLFSHOP")]) },
    range: { revenueOre: splitComplete ? rangeGrossOre : null, laborOre: laborRange, costOre: costRange, profit: profitOf(rangeNet, laborRange, costRange, [...splitReason, ...costReasons("BOLLPLOCKARE")]) },
  };
}

/** Lönekostnad som andel av omsättningen i procent (en decimal). Null när lön eller omsättning saknas, så kortet kan döljas. */
export function laborPctOfRevenue(laborOre: number, revenueOre: number): number | null {
  if (laborOre <= 0 || revenueOre <= 0) return null;
  return laborShare(laborOre, revenueOre);
}

/** Procentuell förändring (heltal). Null när jämförelsen saknar mening (inget eller negativt värde att jämföra med). */
export function pctChange(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/** Vinstmarginal i procent (en decimal): vinst delat med omsättning utan moms. Null utan omsättning. */
export function marginPct(profitOre: number, netRevenueOre: number): number | null {
  return netRevenueOre > 0 ? Math.round((profitOre / netRevenueOre) * 1000) / 10 : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tidsserier till diagrammen
// ---------------------------------------------------------------------------------------------------------------------

export type SeriesPoint = {
  /** Första dagen i punkten (dagen, eller måndagen för en vecka). */
  date: string;
  /** Sista dagen i punkten. */
  to: string;
  label: string;
  /** Omsättning i den valda grunden (utan moms om moms finns överallt, annars med). Null = inget avslut. */
  total: number | null;
  shop: number | null;
  range: number | null;
  /** Vinst för punkten. Null när den inte kan beräknas. */
  profit: number | null;
  profitShop: number | null;
  profitRange: number | null;
  missing: boolean;
};

export type SeriesInput = { days: readonly StatsDay[]; costs: readonly StatsCostRow[]; basis: Basis };

/** Dag för dag om perioden är kort, annars vecka för vecka (så att diagrammet förblir läsbart). */
export const WEEKLY_FROM_DAYS = 63;

/** Intäkt för en dag i vald grund. Moms på verksamhetsdelarna fördelas i proportion till försäljningen. */
function revenueParts(d: StatsDay, basis: Basis): { total: number; shop: number | null; range: number | null } | null {
  if (!d.closed || d.totalOre === null) return null;
  const f = basis === "NET" && d.vatOre !== null && d.totalOre > 0 ? (d.totalOre - d.vatOre) / d.totalOre : 1;
  const conv = (v: number | null) => (v === null ? null : Math.round(v * f));
  const total = basis === "NET" && d.vatOre !== null ? d.totalOre - d.vatOre : d.totalOre;
  return { total, shop: conv(d.shopOre), range: conv(d.rangeOre) };
}

export function buildSeries({ days, costs, basis }: SeriesInput, profitAllowed: { total: boolean; shop: boolean; range: boolean }): SeriesPoint[] {
  const daily = days.map((d) => {
    const r = revenueParts(d, basis);
    const m = d.date.slice(0, 7);
    const cost = (cat: Division) => dailyCost(m, costs.filter((c) => c.month === m && c.category === cat).reduce((n, c) => n + c.amountOre, 0), d.date);
    const cs = cost("GOLFSHOP");
    const cr = cost("BOLLPLOCKARE");
    return {
      date: d.date,
      missing: d.missing,
      total: r?.total ?? null,
      shop: r?.shop ?? null,
      range: r?.range ?? null,
      profit: r && profitAllowed.total && basis === "NET" ? r.total - d.laborShopOre - d.laborRangeOre - cs - cr : null,
      profitShop: r && r.shop !== null && profitAllowed.shop && basis === "NET" ? r.shop - d.laborShopOre - cs : null,
      profitRange: r && r.range !== null && profitAllowed.range && basis === "NET" ? r.range - d.laborRangeOre - cr : null,
    };
  });
  const weekly = days.length >= WEEKLY_FROM_DAYS;
  const groups = new Map<string, typeof daily>();
  for (const p of daily) {
    const key = weekly ? weekPeriod(p.date).from : p.date;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const sum = (xs: (number | null)[]) => (xs.every((x) => x === null) ? null : xs.reduce<number>((n, x) => n + (x ?? 0), 0));
  return [...groups.entries()].map(([date, ps]) => {
    const to = ps[ps.length - 1].date;
    const label = weekly ? `v. ${weekPeriod(date).label.split(" ")[1]}` : date.slice(8);
    return {
      date,
      to,
      label,
      total: sum(ps.map((p) => p.total)),
      shop: sum(ps.map((p) => p.shop)),
      range: sum(ps.map((p) => p.range)),
      // En punkt har bara vinst om alla dagar med avslut i punkten har vinst (annars vore summan missvisande).
      profit: ps.some((p) => p.total !== null && p.profit === null) ? null : sum(ps.map((p) => p.profit)),
      profitShop: ps.some((p) => p.shop !== null && p.profitShop === null) ? null : sum(ps.map((p) => p.profitShop)),
      profitRange: ps.some((p) => p.range !== null && p.profitRange === null) ? null : sum(ps.map((p) => p.profitRange)),
      missing: ps.some((p) => p.missing),
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Bästa och sämsta dagar
// ---------------------------------------------------------------------------------------------------------------------

export type RankedDay = { date: string; weekday: string; valueOre: number };

const weekdayName = (date: string) => DateTime.fromISO(date, { zone: STOCKHOLM_TZ }).setLocale("sv").toFormat("cccc");

/** De `n` bästa och sämsta dagarna (efter omsättning i vald grund). Bara dagar med avslut. Delas inte om det finns färre än 2n dagar. */
export function bestAndWorstDays(days: readonly StatsDay[], basis: Basis, n = 3): { best: RankedDay[]; worst: RankedDay[] } {
  const rows = days
    .map((d) => ({ d, r: revenueParts(d, basis) }))
    .filter((x): x is { d: StatsDay; r: NonNullable<ReturnType<typeof revenueParts>> } => x.r !== null)
    .map((x) => ({ date: x.d.date, weekday: weekdayName(x.d.date), valueOre: x.r.total }));
  const byValue = [...rows].sort((a, b) => b.valueOre - a.valueOre || a.date.localeCompare(b.date));
  const take = rows.length >= n * 2 ? n : Math.floor(rows.length / 2);
  return { best: byValue.slice(0, take), worst: byValue.slice(-take || rows.length).reverse().slice(0, take) };
}

/** Grunden för omsättningen: utan moms bara om moms finns på alla avslut i alla jämförda perioder. */
export function chooseBasis(...summaries: (Summary | null)[]): Basis {
  return summaries.every((s) => s === null || s.vatComplete) ? "NET" : "GROSS";
}

/** Dagarna i en period som hunnit gå, som tomma rader (fylls med data av tjänsten). */
export function elapsedDates(range: { from: string; to: string }, today: string): string[] {
  const end = elapsedTo(range, today);
  return end ? datesInPeriod({ from: range.from, to: end }) : [];
}

