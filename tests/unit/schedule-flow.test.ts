import { describe, expect, it } from "vitest";
import { publishDue, scheduleFlowStatus } from "@/domain/schedule-flow";

const c = (draft: number, pending: number, approved: number, changeRequested = 0) => ({ draft, pending, approved, changeRequested });

describe("schemats läge", () => {
  it("tomt, utkast och skickat", () => {
    expect(scheduleFlowStatus(c(0, 0, 0), false)).toBe("EMPTY");
    expect(scheduleFlowStatus(c(5, 0, 0), false)).toBe("DRAFT");
    expect(scheduleFlowStatus(c(0, 8, 0), false)).toBe("SENT");
  });
  it("väntar på svar när några svarat", () => {
    expect(scheduleFlowStatus(c(0, 3, 5), false)).toBe("WAITING");
  });
  it("ändring begärd går före väntar och skickat", () => {
    expect(scheduleFlowStatus(c(0, 3, 5, 1), false)).toBe("CHANGE_REQUESTED");
    expect(scheduleFlowStatus(c(0, 3, 0, 1), false)).toBe("CHANGE_REQUESTED");
  });
  it("godkänt när alla svarat ja, slutgiltigt bara när Admin fastställt och inget återstår", () => {
    expect(scheduleFlowStatus(c(0, 0, 8), false)).toBe("APPROVED");
    expect(scheduleFlowStatus(c(0, 0, 8), true)).toBe("FINAL");
    expect(scheduleFlowStatus(c(0, 1, 7), true)).toBe("FINAL"); // Admin får fastställa trots att någon inte svarat
    expect(scheduleFlowStatus(c(0, 1, 6, 1), true)).toBe("CHANGE_REQUESTED"); // en begärd ändring hindrar
    expect(scheduleFlowStatus(c(2, 0, 8), true)).toBe("APPROVED"); // nya utkast efter fastställandet
  });
  it("nya utkast bredvid publicerade pass gör inte hela schemat till utkast", () => {
    expect(scheduleFlowStatus(c(2, 0, 8), false)).toBe("APPROVED");
    expect(scheduleFlowStatus(c(2, 4, 0), false)).toBe("SENT");
  });
});

describe("när schemat ska ut", () => {
  it("ingen påminnelse före den 10:e", () => {
    expect(publishDue(new Date("2026-05-09T10:00:00Z"))).toBeNull();
  });
  it("10–14: snart, 15: dags, efter: sent. Gäller nästa månad", () => {
    expect(publishDue(new Date("2026-05-10T10:00:00Z"))).toEqual({ year: 2026, month: 6, stage: "SOON" });
    expect(publishDue(new Date("2026-05-14T10:00:00Z"))).toMatchObject({ stage: "SOON" });
    expect(publishDue(new Date("2026-05-15T10:00:00Z"))).toMatchObject({ month: 6, stage: "DUE" });
    expect(publishDue(new Date("2026-05-20T10:00:00Z"))).toMatchObject({ stage: "LATE" });
  });
  it("december pekar på januari nästa år, och datumet räknas i Stockholm", () => {
    expect(publishDue(new Date("2026-12-12T10:00:00Z"))).toEqual({ year: 2027, month: 1, stage: "SOON" });
    expect(publishDue(new Date("2026-05-09T22:30:00Z"))).toMatchObject({ month: 6 }); // 00.30 den 10:e i Stockholm
  });
});
