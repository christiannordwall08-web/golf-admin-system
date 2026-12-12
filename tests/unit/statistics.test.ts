import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEASON,
  type StatsCostRow,
  type StatsDay,
  bestAndWorstDays,
  buildSeries,
  chooseBasis,
  comparisonRange,
  currentSeason,
  dailyCost,
  elapsedTo,
  isValidSeason,
  laborPctOfRevenue,
  marginPct,
  pctChange,
  resolveStatsRange,
  seasonOfYear,
  summarize,
} from "@/domain/statistics";

const day = (date: string, o: Partial<StatsDay> = {}): StatsDay => ({
  date,
  closed: true,
  missing: false,
  totalOre: 10_000_00,
  shopOre: 8_000_00,
  rangeOre: 2_000_00,
  vatOre: 2_000_00,
  laborShopOre: 0,
  laborRangeOre: 0,
  ...o,
});
const noDay = (date: string, o: Partial<StatsDay> = {}): StatsDay => ({ date, closed: false, missing: false, totalOre: null, shopOre: null, rangeOre: null, vatOre: null, laborShopOre: 0, laborRangeOre: 0, ...o });
const COSTS_NOV: StatsCostRow[] = [
  { month: "2026-11", category: "GOLFSHOP", amountOre: 3_000_00 },
  { month: "2026-11", category: "BOLLPLOCKARE", amountOre: 0 },
];

describe("perioder", () => {
  const today = "2026-11-25"; // onsdag

  it("läser vald period och faller tillbaka på denna månad vid ogiltigt värde", () => {
    expect(resolveStatsRange({ p: "idag" }, today)).toMatchObject({ kind: "idag", from: today, to: today });
    expect(resolveStatsRange({ p: "vecka" }, today)).toMatchObject({ kind: "vecka", from: "2026-11-23", to: "2026-11-29" });
    expect(resolveStatsRange({ p: "manad" }, today)).toMatchObject({ kind: "manad", from: "2026-11-01", to: "2026-11-30" });
    expect(resolveStatsRange({}, today)).toMatchObject({ kind: "manad" });
    expect(resolveStatsRange({ p: "något-annat" }, today)).toMatchObject({ kind: "manad" });
    expect(resolveStatsRange({ p: "eget", fran: "2026-11-03", till: "2026-11-10" }, today)).toMatchObject({ kind: "eget", from: "2026-11-03", to: "2026-11-10" });
    // Eget intervall utan datum: fliken finns kvar med förval (förra månaden) och inget fel.
    const blank = resolveStatsRange({ p: "eget" }, today);
    expect(blank).toMatchObject({ kind: "eget", from: "2026-10-01", to: "2026-10-31" });
    expect(blank.problem).toBeUndefined();
  });

  it("eget intervall med orimliga datum ger ett begripligt meddelande och ett förval, aldrig ett fel", () => {
    const bad = [
      { fran: "2026-11-10", till: "2026-11-03" }, // omvänd ordning
      { fran: "2026-02-30", till: "2026-03-05" }, // falskt datum
      { fran: "2025-01-01", till: "2026-11-01" }, // över 366 dagar
      { fran: "x", till: "y" },
      { fran: "2026-11-10", till: "2026-12-31" }, // framtiden
      { fran: "2027-01-01", till: "2027-01-05" }, // helt i framtiden
      { fran: "0001-01-01", till: "0001-01-31" }, // orimligt år
      { fran: "2026-11-10" }, // bara ett datum
    ];
    for (const b of bad) {
      const r = resolveStatsRange({ p: "eget", ...b }, today);
      expect(r.kind).toBe("eget");
      expect(r.problem).toBeTruthy();
      expect(r.from).toBe("2026-10-01"); // förval: förra månaden
    }
    // Till = idag är tillåtet.
    expect(resolveStatsRange({ p: "eget", fran: "2026-11-01", till: today }, today).problem).toBeUndefined();
  });

  it("säsongen: pågående, senast avslutade utanför säsong, och över årsskifte", () => {
    expect(currentSeason("2026-06-10", DEFAULT_SEASON)).toEqual({ from: "2026-04-01", to: "2026-10-31" });
    expect(currentSeason("2026-12-08", DEFAULT_SEASON)).toEqual({ from: "2026-04-01", to: "2026-10-31" });
    expect(currentSeason("2026-03-01", DEFAULT_SEASON)).toEqual({ from: "2025-04-01", to: "2025-10-31" });
    const winter = { startMonth: 11, startDay: 1, endMonth: 3, endDay: 31 };
    expect(seasonOfYear(2026, winter)).toEqual({ from: "2026-11-01", to: "2027-03-31" });
    expect(currentSeason("2027-01-15", winter)).toEqual({ from: "2026-11-01", to: "2027-03-31" });
    expect(resolveStatsRange({ p: "sasong" }, "2026-06-10")).toMatchObject({ kind: "sasong", label: "Säsongen 2026" });
    expect(isValidSeason({ startMonth: 2, startDay: 30, endMonth: 10, endDay: 31 })).toBe(false);
    expect(isValidSeason({ startMonth: 13, startDay: 1, endMonth: 10, endDay: 31 })).toBe(false);
  });

  it("pågående period räknas bara till idag och jämförs med lika många dagar före", () => {
    const week = resolveStatsRange({ p: "vecka" }, today);
    expect(elapsedTo(week, today)).toBe(today);
    expect(comparisonRange(week, today)).toMatchObject({ from: "2026-11-16", to: "2026-11-18", label: "Föregående vecka" });
    expect(comparisonRange(resolveStatsRange({ p: "idag" }, today), today)).toMatchObject({ from: "2026-11-18", to: "2026-11-18" });
    expect(comparisonRange(resolveStatsRange({ p: "manad" }, today), today)).toMatchObject({ from: "2026-10-01", to: "2026-10-25", label: "Föregående månad" });
    // Månad med fler dagar än förra månaden: jämförelsen klipps vid förra månadens slut.
    const mar = resolveStatsRange({ p: "manad" }, "2026-03-31");
    expect(comparisonRange(mar, "2026-03-31")).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
    const seasonRange = resolveStatsRange({ p: "sasong" }, "2026-06-10");
    expect(comparisonRange(seasonRange, "2026-06-10")).toMatchObject({ from: "2025-04-01", to: "2025-06-10", label: "Föregående säsong" });
    const custom = resolveStatsRange({ p: "eget", fran: "2026-11-10", till: "2026-11-14" }, today);
    expect(comparisonRange(custom, today)).toMatchObject({ from: "2026-11-05", to: "2026-11-09" });
    // En period som inte börjat har inget att jämföra.
    expect(elapsedTo({ from: "2026-12-01", to: "2026-12-31" }, today)).toBeNull();
    expect(comparisonRange({ kind: "manad", from: "2026-12-01", to: "2026-12-31", label: "" }, today)).toBeNull();
  });
});

describe("kostnadsfördelning", () => {
  it("en hel månad summerar exakt till beloppet, utan förlorade ören", () => {
    for (const amount of [0, 1, 100_00, 3_000_00, 12_345_67]) {
      let sum = 0;
      for (let d = 1; d <= 30; d++) sum += dailyCost("2026-11", amount, `2026-11-${String(d).padStart(2, "0")}`);
      expect(sum).toBe(amount);
    }
  });
});

describe("summering, moms och vinst", () => {
  const days = ["2026-11-23", "2026-11-24", "2026-11-25"].map((d) => day(d, { laborShopOre: 200_00, laborRangeOre: 50_00 }));

  it("omsättning utan moms, uppdelning och vinst = omsättning utan moms − lön − kostnader", () => {
    const s = summarize(days, COSTS_NOV, "2026-11-23", "2026-11-25");
    expect(s).toMatchObject({ grossOre: 30_000_00, netOre: 24_000_00, shopGrossOre: 24_000_00, rangeGrossOre: 6_000_00, closingDays: 3, vatComplete: true, splitComplete: true });
    expect(s.costOre).toBe(300_00); // 3 000 kr / 30 dagar × 3 dagar
    expect(s.laborOre).toBe(750_00);
    expect(s.profit).toEqual({ state: "ok", ore: 24_000_00 - 750_00 - 300_00 });
    // Verksamhetsdelarna: moms fördelas i proportion till försäljningen (80/20).
    expect(s.shop.profit).toEqual({ state: "ok", ore: 19_200_00 - 600_00 - 300_00 });
    expect(s.range.profit).toEqual({ state: "ok", ore: 4_800_00 - 150_00 - 0 });
    expect(marginPct(24_000_00 - 750_00 - 300_00, 24_000_00)).toBe(95.6);
  });

  it("räknar ingen vinst när något saknas, och säger varför", () => {
    const noCosts = summarize(days, [], "2026-11-23", "2026-11-25");
    expect(noCosts.profit.state).toBe("unknown");
    expect(noCosts.profit.state === "unknown" && noCosts.profit.reasons.join(" ")).toContain("Kostnader saknas");
    expect(noCosts.monthsMissingCosts).toHaveLength(2);

    const noVat = summarize([day("2026-11-23", { vatOre: null }), ...days.slice(1)], COSTS_NOV, "2026-11-23", "2026-11-25");
    expect(noVat.vatComplete).toBe(false);
    expect(noVat.netOre).toBeNull();
    expect(noVat.profit.state === "unknown" && noVat.profit.reasons).toContain("Moms saknas på dagsavslut");

    const missingDay = summarize([...days, noDay("2026-11-26", { missing: true })], COSTS_NOV, "2026-11-23", "2026-11-26");
    expect(missingDay.missingDays).toEqual(["2026-11-26"]);
    expect(missingDay.profit.state).toBe("unknown");

    const noSplit = summarize([day("2026-11-23", { shopOre: null, rangeOre: null }), ...days.slice(1)], COSTS_NOV, "2026-11-23", "2026-11-25");
    expect(noSplit.splitComplete).toBe(false);
    expect(noSplit.profit.state).toBe("ok"); // totalen behöver ingen uppdelning
    expect(noSplit.shop.profit.state).toBe("unknown");
    expect(noSplit.shop.revenueOre).toBeNull();

    expect(summarize([noDay("2026-11-23")], COSTS_NOV, "2026-11-23", "2026-11-23").profit.state).toBe("unknown");
  });

  it("kostnader för en månad där perioden bara är en del fördelas per dag", () => {
    const one = summarize([day("2026-11-10")], COSTS_NOV, "2026-11-10", "2026-11-10");
    expect(one.costOre).toBe(100_00);
  });

  it("procentförändring och marginal", () => {
    expect(pctChange(120, 100)).toBe(20);
    expect(pctChange(80, 100)).toBe(-20);
    expect(pctChange(5, 0)).toBeNull();
    expect(pctChange(5, -3)).toBeNull();
    expect(marginPct(10, 0)).toBeNull();
  });

  it("jämförelsen bygger på samma grund: utan moms bara om moms finns i båda perioderna", () => {
    const a = summarize(days, COSTS_NOV, "2026-11-23", "2026-11-25");
    const b = summarize([day("2026-11-16", { vatOre: null })], COSTS_NOV, "2026-11-16", "2026-11-16");
    expect(chooseBasis(a, a)).toBe("NET");
    expect(chooseBasis(a, b)).toBe("GROSS");
    expect(chooseBasis(a, null)).toBe("NET");
  });
});

describe("tidsserier", () => {
  it("en dag utan avslut ritas som saknad (null), aldrig som noll, och vinst bara när den får beräknas", () => {
    const ds = [day("2026-11-23"), noDay("2026-11-24", { missing: true }), day("2026-11-25")];
    const s = buildSeries({ days: ds, costs: COSTS_NOV, basis: "NET" }, { total: true, shop: true, range: true });
    expect(s.map((p) => p.total)).toEqual([8_000_00, null, 8_000_00]);
    expect(s[1].missing).toBe(true);
    expect(s[0].profit).toBe(8_000_00 - 100_00);
    const off = buildSeries({ days: ds, costs: COSTS_NOV, basis: "NET" }, { total: false, shop: false, range: false });
    expect(off.every((p) => p.profit === null && p.profitShop === null)).toBe(true);
    const gross = buildSeries({ days: ds, costs: COSTS_NOV, basis: "GROSS" }, { total: true, shop: true, range: true });
    expect(gross[0].total).toBe(10_000_00);
    expect(gross[0].profit).toBeNull(); // vinst bara på omsättning utan moms
  });

  it("långa perioder samlas per vecka, och veckans summa är summan av dagarna", () => {
    const dates = Array.from({ length: 70 }, (_, i) => new Date(Date.UTC(2026, 3, 1 + i)).toISOString().slice(0, 10));
    const s = buildSeries({ days: dates.map((d) => day(d)), costs: [], basis: "GROSS" }, { total: false, shop: false, range: false });
    expect(s.length).toBeLessThan(15);
    expect(s.reduce((n, p) => n + (p.total ?? 0), 0)).toBe(70 * 10_000_00);
  });
});

describe("bästa och sämsta dagar", () => {
  it("rangordnar efter omsättning och delar inte om det är för få dagar", () => {
    const ds = [1, 2, 3, 4, 5, 6, 7].map((n) => day(`2026-11-0${n}`, { totalOre: n * 1_000_00, vatOre: 0 }));
    const r = bestAndWorstDays(ds, "GROSS", 3);
    expect(r.best.map((x) => x.date)).toEqual(["2026-11-07", "2026-11-06", "2026-11-05"]);
    expect(r.worst.map((x) => x.date)).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"]);
    const few = bestAndWorstDays(ds.slice(0, 3), "GROSS", 3);
    expect(few.best).toHaveLength(1);
    expect(few.worst).toHaveLength(1);
    expect(bestAndWorstDays([noDay("2026-11-01")], "GROSS").best).toEqual([]);
  });
});

describe("lön i procent av omsättning", () => {
  it("visas bara när både lön och omsättning finns", () => {
    expect(laborPctOfRevenue(2_500_00, 10_000_00)).toBe(25);
    expect(laborPctOfRevenue(1_234_00, 10_000_00)).toBe(12.3);
    expect(laborPctOfRevenue(0, 10_000_00)).toBeNull();
    expect(laborPctOfRevenue(500_00, 0)).toBeNull();
  });
});
