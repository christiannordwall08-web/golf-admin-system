import { describe, expect, it } from "vitest";
import { overtimeOf, unpaidBreakFor, validateTimeRules } from "@/domain/time-rules";

describe("obetald rast", () => {
  const rules = { breakAfterMinutes: 300, breakMinutes: 30 }; // pass på minst 5 timmar får 30 minuter avdraget
  it("dras bara av för pass som är långa nog", () => {
    expect(unpaidBreakFor(240, rules)).toBe(0);
    expect(unpaidBreakFor(299, rules)).toBe(0);
    expect(unpaidBreakFor(300, rules)).toBe(30);
    expect(unpaidBreakFor(480, rules)).toBe(30);
  });
  it("ingen regel, ingen rast", () => {
    expect(unpaidBreakFor(600, { breakAfterMinutes: 0, breakMinutes: 0 })).toBe(0);
    expect(unpaidBreakFor(600, { breakAfterMinutes: 300, breakMinutes: 0 })).toBe(0);
  });
  it("rasten gör aldrig passet tomt", () => {
    expect(unpaidBreakFor(20, { breakAfterMinutes: 10, breakMinutes: 60 })).toBe(19);
  });
  it("reglerna kontrolleras", () => {
    expect(validateTimeRules({ breakAfterMinutes: 300, breakMinutes: 30 })).toBeNull();
    expect(validateTimeRules({ breakAfterMinutes: 0, breakMinutes: 0 })).toBeNull();
    expect(validateTimeRules({ breakAfterMinutes: 300, breakMinutes: 0 })).toMatch(/både/);
    expect(validateTimeRules({ breakAfterMinutes: -1, breakMinutes: 30 })).toMatch(/0–1440/);
    expect(validateTimeRules({ breakAfterMinutes: 300, breakMinutes: 500 })).toMatch(/0–240/);
    expect(validateTimeRules({ breakAfterMinutes: 300.5, breakMinutes: 30 })).toBeTruthy();
  });
});

describe("övertid", () => {
  it("tid utöver schemat, och bara när det finns ett fast schema", () => {
    expect(overtimeOf(270, 240, true)).toBe(30);
    expect(overtimeOf(240, 240, true)).toBe(0);
    expect(overtimeOf(200, 240, true)).toBe(0);
    expect(overtimeOf(400, 240, false)).toBe(0);
  });
});
