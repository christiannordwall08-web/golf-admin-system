import { describe, expect, it } from "vitest";
import { buildPaxml, holidayPayOre, hundredthsPerDay, paxmlTimestamp } from "@/domain/payroll-export";

describe("holidayPayOre", () => {
  it("12 % av ersättningen, avrundat till hela ören, även negativa justeringar", () => {
    expect(holidayPayOre(100_000)).toBe(12_000); // 1 000 kr -> 120 kr
    expect(holidayPayOre(12_345)).toBe(1_481); // 1 481,4 -> 1 481
    expect(holidayPayOre(12_350)).toBe(1_482); // 1 482,0
    expect(holidayPayOre(-12_345)).toBe(-1_481);
    expect(holidayPayOre(0)).toBe(0);
    expect(() => holidayPayOre(1.5)).toThrow();
  });
});

describe("buildPaxml", () => {
  const at = new Date("2026-12-01T10:00:00Z");
  it("en tidtransaktion per person och dag, sammanslaget, sorterat, timmar med punkt", () => {
    const x = buildPaxml({
      exportedAt: at,
      companyName: "Golf & Co <AB>",
      lines: [
        { payrollEmployeeNumber: "12", date: "2026-11-03", minutes: 240 },
        { payrollEmployeeNumber: "2", date: "2026-11-02", minutes: 90 },
        { payrollEmployeeNumber: "12", date: "2026-11-03", minutes: 45 },
        { payrollEmployeeNumber: "2", date: "2026-11-05", minutes: 0 },
      ],
    });
    expect(x).toContain("<format>LÖNIN</format>");
    expect(x).toContain("<version>2.2</version>");
    expect(x).toContain("<foretagnamn>Golf &amp; Co &lt;AB&gt;</foretagnamn>");
    const trans = [...x.matchAll(/<tidtrans anstid="([^"]+)">\s*<tidkod>(\w+)<\/tidkod>\s*<datum>([\d-]+)<\/datum>\s*<timmar>([\d.]+)<\/timmar>/g)].map((m) => m.slice(1));
    expect(trans).toEqual([
      ["2", "ARB", "2026-11-02", "1.50"],
      ["12", "ARB", "2026-11-03", "4.75"],
    ]);
  });

  it("nekar saknat anställningsnummer, fel datum och ogiltig tidkod", () => {
    expect(() => buildPaxml({ exportedAt: at, lines: [{ payrollEmployeeNumber: " ", date: "2026-11-01", minutes: 60 }] })).toThrow(/Anställningsnummer/);
    expect(() => buildPaxml({ exportedAt: at, lines: [{ payrollEmployeeNumber: "1", date: "1/11", minutes: 60 }] })).toThrow(/datum/);
    expect(() => buildPaxml({ exportedAt: at, timeCode: "<x>", lines: [] })).toThrow(/tidkod/);
  });
});

describe("PAXml: avrundning per person och tidpunkt i svensk tid", () => {
  it("summan per person stämmer med Excel: 20 dagar à 50 min blir 16,67 h, inte 16,60 h", () => {
    const days = hundredthsPerDay(Array(20).fill(50));
    expect(days.reduce((n, h) => n + h, 0)).toBe(1667);
    expect(days.every((h) => h === 83 || h === 84)).toBe(true); // varje dag högst en hundradel från det exakta värdet
    const x = buildPaxml({ exportedAt: new Date("2026-12-01T10:00:00Z"), lines: Array.from({ length: 20 }, (_, i) => ({ payrollEmployeeNumber: "7", date: `2026-11-${String(i + 1).padStart(2, "0")}`, minutes: 50 })) });
    const sum = [...x.matchAll(/<timmar>([\d.]+)<\/timmar>/g)].reduce((n, m) => n + Math.round(Number(m[1]) * 100), 0);
    expect(sum).toBe(1667);
  });

  it("jämna timmar ändras inte, och personer avrundas var för sig", () => {
    expect(hundredthsPerDay([60, 90, 45])).toEqual([100, 150, 75]);
    expect(hundredthsPerDay([10, 10, 10])).toEqual([17, 17, 16]); // 30 min = 0,50 h
    expect(hundredthsPerDay([])).toEqual([]);
  });

  it("<datum> i huvudet är Stockholms lokaltid, även vid sommartid och runt midnatt", () => {
    expect(paxmlTimestamp(new Date("2026-11-02T07:30:00Z"))).toBe("2026-11-02T08:30:00");
    expect(paxmlTimestamp(new Date("2026-07-01T22:30:00Z"))).toBe("2026-07-02T00:30:00");
    expect(buildPaxml({ exportedAt: new Date("2026-11-02T07:30:00Z"), lines: [] })).toContain("<datum>2026-11-02T08:30:00</datum>");
  });
});
