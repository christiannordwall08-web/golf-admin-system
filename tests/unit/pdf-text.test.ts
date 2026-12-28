import { describe, expect, it } from "vitest";
import { pdfSafe, wrapText } from "@/server/pdf/text";

// Ett tecken = 1 enhet bred, så att radbrytningen kan provas utan typsnitt.
const measure = (s: string) => s.length;

describe("pdfSafe – bara tecken som Helvetica (WinAnsi) kan koda", () => {
  it("behåller svenska bokstäver och ersätter styrtecken som annars kraschar PDF:en", () => {
    expect(pdfSafe("Åsa Öberg – kassan stämde €")).toBe("Åsa Öberg – kassan stämde €");
    expect(pdfSafe("a\u007fb\u0081c\u008dd\u009de")).toBe("a?b?c?d?e");
    expect(pdfSafe("smile 😀")).toBe("smile ?");
    expect(pdfSafe("rad1\nrad2")).toBe("rad1 rad2");
  });
});

describe("wrapText", () => {
  it("bryter vanliga ord vid mellanslag", () => {
    expect(wrapText("ett två tre fyra", 8, measure)).toEqual(["ett två", "tre fyra"]);
  });

  it("bryter ord som är bredare än raden, så att inget går utanför sidan", () => {
    const lines = wrapText(`se ${"1".repeat(25)} slut`, 10, measure);
    expect(lines.every((l) => measure(l) <= 10)).toBe(true);
    expect(lines.join("").replace(/ /g, "")).toBe(`se${"1".repeat(25)}slut`);
  });
});
