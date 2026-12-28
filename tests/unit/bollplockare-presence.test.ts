import { describe, expect, it } from "vitest";
import { isInPresenceWindow } from "@/modules/bollplockare/domain/presence";

const now = new Date("2026-11-24T19:10:00Z"); // tisdag 20.10 i Stockholm

describe("vittneskontrollens tidsfönster", () => {
  it("pågående pass som startade idag eller i går gäller", () => {
    expect(isInPresenceWindow({ startedAt: new Date("2026-11-24T18:45:00Z"), endedAt: null }, now)).toBe(true);
    expect(isInPresenceWindow({ startedAt: new Date("2026-11-23T18:45:00Z"), endedAt: null }, now)).toBe(true);
  });
  it("nyss avslutat pass gäller, ett som slutade för mer än 12 timmar sedan inte", () => {
    expect(isInPresenceWindow({ startedAt: new Date("2026-11-24T08:00:00Z"), endedAt: new Date("2026-11-24T10:00:00Z") }, now)).toBe(true);
    expect(isInPresenceWindow({ startedAt: new Date("2026-11-23T18:00:00Z"), endedAt: new Date("2026-11-23T19:00:00Z") }, now)).toBe(false);
  });
  it("gamla pass, pass utan start och pass i framtiden gäller inte", () => {
    expect(isInPresenceWindow({ startedAt: new Date("2026-11-10T18:45:00Z"), endedAt: new Date("2026-11-10T19:30:00Z") }, now)).toBe(false);
    expect(isInPresenceWindow({ startedAt: null, endedAt: null }, now)).toBe(false);
    expect(isInPresenceWindow({ startedAt: new Date("2026-11-25T18:45:00Z"), endedAt: null }, now)).toBe(false);
  });
});
