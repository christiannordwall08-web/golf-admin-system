import { describe, expect, it } from "vitest";
import { buildPaxml, holidayPayOre } from "@/domain/payroll-export";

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
