import { describe, expect, it } from "vitest";
import { keptShiftsText, releaseCheckboxText, summarizeTimeOffShifts, timeOffShiftOutcome } from "@/domain/time-off";

const NOW = new Date("2026-11-20T10:00:00Z");
const later = new Date("2026-11-25T10:00:00Z");
const earlier = new Date("2026-11-20T09:00:00Z");

describe("timeOffShiftOutcome: vad händer med passet när ledigheten godkänns", () => {
  it("publicerat kommande pass läggs ut, utkast tas bort, startat eller registrerat rörs inte", () => {
    expect(timeOffShiftOutcome({ startsAt: later, publicationStatus: "PUBLISHED", hasTimeEntry: false }, NOW)).toBe("RELEASE");
    expect(timeOffShiftOutcome({ startsAt: later, publicationStatus: "DRAFT", hasTimeEntry: false }, NOW)).toBe("REMOVE_DRAFT");
    expect(timeOffShiftOutcome({ startsAt: earlier, publicationStatus: "PUBLISHED", hasTimeEntry: false }, NOW)).toBe("KEEP");
    expect(timeOffShiftOutcome({ startsAt: NOW, publicationStatus: "PUBLISHED", hasTimeEntry: false }, NOW)).toBe("KEEP");
    expect(timeOffShiftOutcome({ startsAt: later, publicationStatus: "PUBLISHED", hasTimeEntry: true }, NOW)).toBe("KEEP");
  });
});

describe("kryssrutans text säger exakt vad som händer", () => {
  it("räknar och beskriver varje sort för sig", () => {
    const s = summarizeTimeOffShifts(["RELEASE", "RELEASE", "REMOVE_DRAFT", "KEEP"]);
    expect(s).toEqual({ release: 2, removeDraft: 1, keep: 1 });
    expect(releaseCheckboxText(s)).toBe("När jag godkänner: 2 pass tas bort ur personens schema och läggs ut som lediga pass, och 1 utkast tas bort.");
    expect(keptShiftsText(s)).toBe("1 pass har redan börjat eller har tid registrerad och rörs inte. Ordna det i schemat.");
  });

  it("ett pass i singular, bara utkast, och ingen kryssruta när inget kan släppas", () => {
    expect(releaseCheckboxText({ release: 1, removeDraft: 0, keep: 0 })).toBe("När jag godkänner: 1 pass tas bort ur personens schema och läggs ut som ledigt pass.");
    expect(releaseCheckboxText({ release: 0, removeDraft: 3, keep: 0 })).toBe("När jag godkänner: 3 utkast tas bort.");
    expect(releaseCheckboxText({ release: 0, removeDraft: 0, keep: 2 })).toBeNull();
    expect(keptShiftsText({ release: 0, removeDraft: 0, keep: 0 })).toBeNull();
    expect(keptShiftsText({ release: 0, removeDraft: 0, keep: 2 })).toMatch(/2 pass .* Ordna dem/);
  });
});
