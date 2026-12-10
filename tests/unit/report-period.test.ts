import { describe, expect, it } from "vitest";
import { MAX_PERIOD_DAYS, datesInPeriod, periodParamsProblem, monthPeriod, parsePeriodParams, parseWeekKey, periodQuery, previousPeriod, quickPeriods, weekPeriod } from "@/domain/report-period";

const NOW = new Date("2026-12-02T11:00:00Z"); // onsdag

describe("rapportperioder", () => {
  it("vecka måndag–söndag med ISO-veckonummer, även över årsskiftet", () => {
    expect(weekPeriod("2026-12-02")).toMatchObject({ from: "2026-11-30", to: "2026-12-06", key: "2026-W49", label: "Vecka 49 2026" });
    expect(weekPeriod("2027-01-01")).toMatchObject({ from: "2026-12-28", to: "2027-01-03", key: "2026-W53" });
    expect(parseWeekKey("2026-W49")?.from).toBe("2026-11-30");
    expect(parseWeekKey("2026-W60")).toBeNull();
    expect(parseWeekKey("x")).toBeNull();
  });

  it("månad och föregående period", () => {
    const feb = monthPeriod({ year: 2028, month: 2 });
    expect(feb).toMatchObject({ from: "2028-02-01", to: "2028-02-29", label: "Februari 2028" });
    expect(previousPeriod(monthPeriod({ year: 2026, month: 1 })).key).toBe("2025-12");
    expect(previousPeriod(weekPeriod("2026-12-02")).key).toBe("2026-W48");
    const custom = parsePeriodParams({ fran: "2026-11-10", till: "2026-11-12" }, NOW);
    expect(previousPeriod(custom)).toMatchObject({ from: "2026-11-07", to: "2026-11-09" });
  });

  it("läser adressens parametrar och faller tillbaka till innevarande månad", () => {
    expect(parsePeriodParams({ vecka: "2026-W49" }, NOW).kind).toBe("week");
    expect(parsePeriodParams({ m: "2026-10" }, NOW).key).toBe("2026-10");
    expect(parsePeriodParams({ fran: "2026-12-05", till: "2026-12-01" }, NOW).key).toBe("2026-12");
    expect(parsePeriodParams({ fran: "2026-02-30", till: "2026-03-01" }, NOW).key).toBe("2026-12");
    expect(parsePeriodParams({ fran: "2026-01-01", till: "2026-12-31" }, NOW).kind).toBe("month"); // för långt
    expect(datesInPeriod({ from: "2026-03-28", to: "2026-04-01" })).toHaveLength(5); // över sommartid
    expect(datesInPeriod(monthPeriod({ year: 2026, month: 1 })).length).toBeLessThanOrEqual(MAX_PERIOD_DAYS);
    expect(periodQuery(weekPeriod("2026-12-02"))).toBe("vecka=2026-W49");
  });

  it("snabbval", () => {
    expect(quickPeriods(NOW).map((q) => q.period.key)).toEqual(["2026-W49", "2026-W48", "2026-12", "2026-11"]);
  });
});

describe("nästa period", () => {
  it("vecka, månad och eget intervall", async () => {
    const { nextPeriod, weekPeriod, monthPeriod, parsePeriodParams } = await import("@/domain/report-period");
    expect(nextPeriod(weekPeriod("2026-12-28")).key).toBe("2027-W01");
    expect(nextPeriod(monthPeriod({ year: 2026, month: 12 })).key).toBe("2027-01");
    expect(nextPeriod(parsePeriodParams({ fran: "2026-11-01", till: "2026-11-03" }, new Date()))).toMatchObject({ from: "2026-11-04", to: "2026-11-06" });
  });
});

describe("periodParamsProblem – nedladdningar får aldrig tyst bli innevarande månad", () => {
  it("giltiga eller saknade parametrar godkänns", () => {
    expect(periodParamsProblem({})).toBeNull();
    expect(periodParamsProblem({ vecka: "2026-W49" })).toBeNull();
    expect(periodParamsProblem({ m: "2026-11" })).toBeNull();
    expect(periodParamsProblem({ fran: "2026-11-01", till: "2026-11-30" })).toBeNull();
  });

  it("ogiltiga parametrar ger ett svenskt felmeddelande", () => {
    expect(periodParamsProblem({ fran: "2026-01-01", till: "2026-06-30" })).toMatch(/högst 93 dagar/);
    expect(periodParamsProblem({ fran: "2026-12-05", till: "2026-12-01" })).toMatch(/före till-datum/);
    expect(periodParamsProblem({ fran: "2026-02-30", till: "2026-03-01" })).toMatch(/Ogiltigt datum/);
    expect(periodParamsProblem({ fran: "2026-11-01" })).toMatch(/både/);
    expect(periodParamsProblem({ vecka: "2026-W60" })).toMatch(/vecka/);
    expect(periodParamsProblem({ m: "2026-13" })).toMatch(/månad/);
  });
});
