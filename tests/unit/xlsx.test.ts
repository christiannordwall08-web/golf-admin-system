import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildXlsx, crc32 } from "@/server/xlsx";

const sample = () =>
  buildXlsx([
    { name: "Pass", rows: [["Anställd", "Minuter", "Anteckning"], ["Åsa Öberg", 240, "=SUM(A1:A9)"], ["Anna & <Co>", 30.5, null]], widths: [24, 10, 30] },
    { name: "Sammanställning: 2026/10 [test]", rows: [["Namn"], ["x"]] },
  ]);

describe("excel-fil", () => {
  it("crc32 stämmer med den kända kontrollsumman", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("är ett giltigt zip-arkiv med de delar Excel kräver", () => {
    const bytes = sample();
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const text = Buffer.from(bytes).toString("latin1");
    for (const part of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]) expect(text).toContain(part);
  });

  it("zip-verktyget godkänner arkivet och innehållet är rätt kodat", () => {
    const dir = mkdtempSync(join(tmpdir(), "xlsx-test-"));
    const file = join(dir, "t.xlsx");
    writeFileSync(file, sample());
    let tested = "";
    try {
      tested = execFileSync("unzip", ["-t", file], { encoding: "utf8" });
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") return; // inget unzip på den här datorn
      throw e;
    }
    expect(tested).toContain("No errors detected");
    const sheet = execFileSync("unzip", ["-p", file, "xl/worksheets/sheet1.xml"], { encoding: "utf8" });
    expect(sheet).toContain("Åsa Öberg");
    expect(sheet).toContain("Anna &amp; &lt;Co&gt;"); // text är alltid maskerad
    expect(sheet).toContain("<v>240</v>");
    expect(sheet).toContain("<v>30.5</v>");
    expect(sheet).toContain('t="inlineStr"'); // formler skrivs som text, aldrig som formler
    expect(sheet).not.toContain("<f>");
    const book = execFileSync("unzip", ["-p", file, "xl/workbook.xml"], { encoding: "utf8" });
    expect(book).toContain('name="Sammanställning  2026 10  test "'.replace(/\s+"/, '"')) ;
  });

  it("kräver minst ett blad", () => {
    expect(() => buildXlsx([])).toThrow();
  });
});
