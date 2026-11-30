import { describe, expect, it } from "vitest";
import { easterSunday, isWeekendOrHoliday, swedishHolidayName, swedishHolidays } from "@/domain/swedish-holidays";
import { rangeDay } from "@/modules/bollplockare/domain/range-time";

describe("påsk", () => {
  it("räknar rätt påskdag", () => {
    expect(easterSunday(2024)).toEqual({ y: 2024, m: 3, d: 31 });
    expect(easterSunday(2025)).toEqual({ y: 2025, m: 4, d: 20 });
    expect(easterSunday(2026)).toEqual({ y: 2026, m: 4, d: 5 });
    expect(easterSunday(2027)).toEqual({ y: 2027, m: 3, d: 28 });
  });
});

describe("svenska helgdagar 2026", () => {
  const h = swedishHolidays(2026);
  it("har alla allmänna helgdagar", () => {
    expect([...h.entries()].sort()).toEqual([
      ["2026-01-01", "Nyårsdagen"],
      ["2026-01-06", "Trettondedag jul"],
      ["2026-04-03", "Långfredagen"],
      ["2026-04-05", "Påskdagen"],
      ["2026-04-06", "Annandag påsk"],
      ["2026-05-01", "Första maj"],
      ["2026-05-14", "Kristi himmelsfärds dag"],
      ["2026-05-24", "Pingstdagen"],
      ["2026-06-06", "Nationaldagen"],
      ["2026-06-20", "Midsommardagen"],
      ["2026-10-31", "Alla helgons dag"],
      ["2026-12-25", "Juldagen"],
      ["2026-12-26", "Annandag jul"],
    ]);
  });
  it("midsommardagen och alla helgons dag är alltid en lördag", () => {
    for (const y of [2024, 2025, 2026, 2027, 2028, 2031]) {
      for (const [date, name] of swedishHolidays(y)) {
        if (name === "Midsommardagen" || name === "Alla helgons dag") expect(new Date(`${date}T12:00:00Z`).getUTCDay()).toBe(6);
      }
    }
    expect(swedishHolidayName("2025-06-21")).toBe("Midsommardagen");
    expect(swedishHolidayName("2025-11-01")).toBe("Alla helgons dag");
  });
});

describe("isWeekendOrHoliday", () => {
  it("lördag, söndag och helgdag är helg, vardagar och aftnar är det inte", () => {
    expect(isWeekendOrHoliday("2026-11-25")).toBe(false); // onsdag
    expect(isWeekendOrHoliday("2026-11-27")).toBe(false); // fredag
    expect(isWeekendOrHoliday("2026-11-28")).toBe(true); // lördag
    expect(isWeekendOrHoliday("2026-11-29")).toBe(true); // söndag
    expect(isWeekendOrHoliday("2026-05-14")).toBe(true); // torsdag, Kristi himmelsfärd
    expect(isWeekendOrHoliday("2026-06-19")).toBe(false); // midsommarafton är ingen allmän helgdag
    expect(isWeekendOrHoliday("2026-12-24")).toBe(false); // julafton
    expect(isWeekendOrHoliday("inte-ett-datum")).toBe(false);
  });
});

describe("rangeDay med helgstängning", () => {
  const settings = { defaultCloseTime: "20:00", weekendCloseTime: "19:00", checkInMarginMinutes: 20 };
  it("vardag 20.00, lördag/söndag/helgdag 19.00, och incheckning öppnar 20 min före", () => {
    expect(rangeDay("2026-11-25", settings).closeTime).toBe("20:00");
    expect(rangeDay("2026-11-28", settings).closeTime).toBe("19:00");
    expect(rangeDay("2026-11-29", settings).closeTime).toBe("19:00");
    expect(rangeDay("2026-05-14", settings).closeTime).toBe("19:00");
    expect(rangeDay("2026-11-28", settings).earliestCheckIn?.toISOString()).toBe("2026-11-28T17:40:00.000Z"); // 18.40 svensk vintertid
    expect(rangeDay("2026-07-04", settings).earliestCheckIn?.toISOString()).toBe("2026-07-04T16:40:00.000Z"); // 18.40 sommartid
  });
  it("en avvikande tid för just den dagen går före, och utan helgtid gäller vanliga tiden alla dagar", () => {
    expect(rangeDay("2026-11-28", settings, { closeTime: "21:30", isClosed: false }).closeTime).toBe("21:30");
    expect(rangeDay("2026-11-28", settings, { closeTime: null, isClosed: true }).closed).toBe(true);
    expect(rangeDay("2026-11-28", { ...settings, weekendCloseTime: null }).closeTime).toBe("20:00");
    expect(rangeDay("2026-11-28", { defaultCloseTime: "20:00", checkInMarginMinutes: 20 }).closeTime).toBe("20:00");
  });
});
