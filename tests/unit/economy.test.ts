import { describe, expect, it } from "vitest";
import { type EconomyDay, RULES, buildObservations, changePercent, comparableDays, formatShortKr, laborShare, plannedShiftCostOre, totalsOf, withHolidayPay } from "@/domain/economy";

const day = (date: string, revenueOre: number | null, approved = 0, preliminary = 0, missingClosing = false): EconomyDay => ({ date, revenueOre, approvedLaborOre: approved, preliminaryLaborOre: preliminary, missingClosing });
const observe = (days: EconomyDay[], prevDays: EconomyDay[]) =>
  buildObservations({ periodLabel: "Vecka 49 2026", previousLabel: "Veckan före", days, current: totalsOf(days), previous: totalsOf(prevDays), weekdayName: () => "lördag" });

describe("ekonomins nyckeltal", () => {
  it("summerar i ören och räknar dagar med avslut och saknade avslut", () => {
    const t = totalsOf([day("2026-11-30", 10_000_00, 1_000_00, 500_00), day("2026-12-01", null, 200_00, 0, true), day("2026-12-02", 0)]);
    expect(t).toEqual({ revenueOre: 10_000_00, laborOre: 1_700_00, approvedLaborOre: 1_200_00, preliminaryLaborOre: 500_00, plannedLaborOre: 0, laborOnClosingDaysOre: 1_500_00, closingDays: 2, missingClosings: 1 });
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
    expect(obs[1].text).toContain("lördag 2026-12-05");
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

describe("pågående period och prognos", () => {
  it("jämför bara dagarna som gått (idag bara om avslutet finns), hela perioden när den är slut", () => {
    const dec = { from: "2026-12-01", to: "2026-12-31" };
    expect(comparableDays(dec, "2026-12-08", false)).toBe(7); // 1–7 dec mot 1–7 nov
    expect(comparableDays(dec, "2026-12-08", true)).toBe(8);
    expect(comparableDays(dec, "2026-12-01", false)).toBe(0);
    expect(comparableDays(dec, "2027-01-01", false)).toBeNull();
    expect(comparableDays(dec, "2026-11-30", false)).toBe(0);
  });

  it("en påbörjad månad varnar inte för ett ras mot hela månaden före", () => {
    const now = [day("2026-12-01", 5_000_00), day("2026-12-02", 5_000_00)];
    const before = [day("2026-11-01", 5_000_00), day("2026-11-02", 5_000_00)];
    const obs = buildObservations({ periodLabel: "December 2026", previousLabel: "samma 2 dagar månaden före", days: now, current: totalsOf(now), previous: totalsOf(before), weekdayName: () => "" });
    expect(obs[0].tone).toBe("info");
    expect(obs[0].text).toContain("ungefär som samma 2 dagar månaden före (0 %)");
  });

  it("perioden har just börjat: ingen jämförelse alls", () => {
    const now = [day("2026-12-01", 5_000_00, 1_000_00)];
    const obs = buildObservations({ periodLabel: "December 2026", previousLabel: "månaden före", days: now, current: totalsOf(now), previous: totalsOf([]), noComparisonYet: true, weekdayName: () => "" });
    expect(obs[0].text).toContain("precis börjat");
    expect(obs.some((o) => /%\s*jämfört|upp från/.test(o.text))).toBe(false);
  });

  it("planerad lön från schemat visas som prognos och ingår i andelen bara för dagar med avslut", () => {
    const days: EconomyDay[] = [
      { ...day("2026-12-01", 10_000_00), plannedLaborOre: 1_000_00 },
      { ...day("2026-12-20", null), plannedLaborOre: 5_000_00 }, // framtida dag: ingen omsättning än
    ];
    const t = totalsOf(days);
    expect(t).toMatchObject({ laborOre: 0, plannedLaborOre: 6_000_00, laborOnClosingDaysOre: 1_000_00 });
    const obs = buildObservations({ periodLabel: "December 2026", previousLabel: "månaden före", days, current: t, previous: totalsOf([]), weekdayName: () => "" });
    expect(obs.find((o) => o.text.startsWith("Lönekostnaden (timlön"))?.text).toMatch(/prognos.*planerat enligt schemat/);
    expect(obs.find((o) => o.text.includes("av omsättningen"))?.text).toContain("10 %");
  });

  it("planerad kostnad för ett pass: minuter minus obetald rast × timlön", () => {
    expect(plannedShiftCostOre(240, 150_00, { breakAfterMinutes: 0, breakMinutes: 0 })).toBe(600_00);
    expect(plannedShiftCostOre(360, 150_00, { breakAfterMinutes: 300, breakMinutes: 30 })).toBe(825_00);
    expect(plannedShiftCostOre(0, 150_00, { breakAfterMinutes: 0, breakMinutes: 0 })).toBe(0);
  });
});

describe("diagrammets korta belopp", () => {
  it("en decimal mellan 1 000 och 10 000 kr, hela tkr därefter", () => {
    expect(formatShortKr(250_000)).toBe("2,5 tkr");
    expect(formatShortKr(125_000)).toBe("1,3 tkr");
    expect(formatShortKr(149_900)).toBe("1,5 tkr");
    expect(formatShortKr(460_000)).toBe("4,6 tkr");
    expect(formatShortKr(2_000_000)).toBe("20 tkr");
    expect(formatShortKr(99_900)).toBe("999 kr");
    expect(formatShortKr(250_000_000)).toBe("2,5 mn");
    expect(formatShortKr(0)).toBe("0 kr");
  });
});
