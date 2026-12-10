import { describe, expect, it } from "vitest";
import { minorLateWorkWarning } from "@/modules/bollplockare/domain/minors";

describe("varning om sena tider för minderåriga", () => {
  it("ingen varning när rangen stänger tidigt", () => {
    expect(minorLateWorkWarning(["18:00", "19:00", null])).toBeNull();
    expect(minorLateWorkWarning([])).toBeNull();
  });
  it("stängning nära 20: varning för dem som går i grundskolan", () => {
    expect(minorLateWorkWarning(["18:00", "20:00"])).toMatchObject({ level: "SCHOOL_AGE", latestClose: "20:00" });
  });
  it("stängning nära 22 eller senare: varning för alla under 18, med den senaste tiden", () => {
    const w = minorLateWorkWarning(["20:00", "23:30", "21:00"]);
    expect(w).toMatchObject({ level: "UNDER_18", latestClose: "23:30" });
    expect(w!.message).toContain("23.30");
  });
});
