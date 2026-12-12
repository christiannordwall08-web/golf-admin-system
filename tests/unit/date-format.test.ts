import { describe, expect, it } from "vitest";
import { formatDayLong, formatDayShort } from "@/domain/date-format";

describe("datumformat", () => {
  it("kort format utan punkter", () => {
    expect(formatDayShort("2026-12-09")).toBe("ons 9 dec");
    expect(formatDayShort("2026-09-01")).toBe("tis 1 sep");
    expect(formatDayShort("2026-11-10")).toBe("tis 10 nov");
  });
  it("lägger till år bara när det inte är innevarande år", () => {
    expect(formatDayShort("2026-12-09", "2026-12-10")).toBe("ons 9 dec");
    expect(formatDayShort("2025-12-09", "2026-12-10")).toBe("tis 9 dec 2025");
  });
  it("långt format med år", () => {
    expect(formatDayLong("2026-12-09")).toBe("onsdag 9 december 2026");
  });
  it("visar aldrig ISO och avvisar ogiltiga datum", () => {
    expect(formatDayShort("2026-12-09")).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(() => formatDayShort("2026-13-40")).toThrow(RangeError);
    expect(() => formatDayLong("9 dec")).toThrow(RangeError);
  });
});
