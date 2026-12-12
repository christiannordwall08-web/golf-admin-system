import { describe, expect, it } from "vitest";
import { type EconomyDay, RULES, buildObservations, changePercent, economyBasis, laborShare, totalsOf, withBasis, withHolidayPay } from "@/domain/economy";

const day = (date: string, revenueOre: number | null, approved = 0, preliminary = 0, missingClosing = false): EconomyDay => ({ date, revenueOre, approvedLaborOre: approved, preliminaryLaborOre: preliminary, missingClosing });
const observe = (days: EconomyDay[], prevDays: EconomyDay[]) =>
  buildObservations({ periodLabel: "Vecka 49 2026", previousLabel: "Veckan före", days, current: totalsOf(days), previous: totalsOf(prevDays), weekdayName: () => "lördag" });

describe("ekonomins nyckeltal", () => {
  it("summerar i ören och räknar dagar med avslut och saknade avslut", () => {
    const t = totalsOf([day("2026-11-30", 10_000_00, 1_000_00, 500_00), day("2026-12-01", null, 200_00, 0, true), day("2026-12-02", 0)]);
    expect(t).toEqual({ revenueOre: 10_000_00, laborOre: 1_700_00, approvedLaborOre: 1_200_00, preliminaryLaborOre: 500_00, closingDays: 2, missingClosings: 1 });
  });

  it("förändring, andel och semesterersättning", () => {
    expect(changePercent(110, 100)).toBe(10);
    expect(changePercent(5, 0)).toBeNull();
    expect(laborShare(2_345, 10_000)).toBe(23.5);
    expect(laborShare(1, 0)).toBeNull();
    expect(withHolidayPay(100_00)).toBe(112_00);
  });
});

describe("regelbaserad rapport", () => {
  it("tydlig ökning, bästa dag, lönekostnad och bra andel", () => {
    const obs = observe([day("2026-11-30", 10_000_00, 1_000_00), day("2026-12-01", 20_000_00, 1_000_00), day("2026-12-05", 30_000_00, 2_000_00)], [day("2026-11-23", 40_000_00, 4_000_00)]);
    expect(obs.map((o) => o.tone)).toEqual(["good", "info", "info", "good"]);
    expect(obs[0].text).toContain("+50 %");
    expect(obs[1].text).toContain("lördag 5 december 2026");
    expect(obs[3].text).toContain("6,7 %");
  });

  it("varnar för hög andel, saknade avslut och påminner om ej godkänd tid", () => {
    const obs = observe([day("2026-11-30", 10_000_00, 3_000_00, 1_000_00), day("2026-12-01", null, 0, 0, true)], [day("2026-11-23", 10_000_00, 1_000_00)]);
    expect(obs.find((o) => o.text.includes("vilket är högt"))?.tone).toBe("warning");
    expect(obs.find((o) => o.text.includes("saknar dagsavslut"))?.text).toMatch(/^1 dag saknar/);
    expect(obs.at(-1)?.text).toContain("inte är godkänd");
    expect(RULES.highLaborShare).toBe(35);
  });

  it("utan dagsavslut sägs omsättningen vara okänd och ingen andel räknas", () => {
    const obs = observe([day("2026-11-30", null, 1_000_00)], []);
    expect(obs[0].text).toContain("omsättningen är okänd");
    expect(obs.some((o) => o.text.includes("av omsättningen"))).toBe(false);
  });

  it("andelen som stigit märkbart varnas även under gränsen", () => {
    const obs = observe([day("2026-11-30", 10_000_00, 2_000_00)], [day("2026-11-23", 10_000_00, 1_000_00)]);
    expect(obs.find((o) => o.text.includes("upp från"))?.tone).toBe("warning");
  });
});

describe("samma omsättning som Statistik", () => {
  const withVat = (date: string, total: number | null, vat: number | null): EconomyDay => ({ ...day(date, total), vatOre: vat });
  it("utan moms när moms finns på alla avslut i båda perioderna, annars inklusive moms", () => {
    const cur = [withVat("2026-11-02", 12_500_00, 2_500_00), withVat("2026-11-03", null, null)];
    const prev = [withVat("2026-10-02", 10_000_00, 2_000_00)];
    expect(economyBasis(cur, prev)).toBe("NET");
    expect(totalsOf(withBasis(cur, "NET")).revenueOre).toBe(10_000_00);
    expect(economyBasis(cur, [withVat("2026-10-02", 10_000_00, null)])).toBe("GROSS");
    expect(totalsOf(withBasis(cur, "GROSS")).revenueOre).toBe(12_500_00);
  });
});
