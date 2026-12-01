import { describe, expect, it } from "vitest";
import { type Ring, interiorPoint, offsetPoint } from "@/modules/bollplockare/domain/geo";
import { type PositionConfig, type PositionSample, assessPosition } from "@/modules/bollplockare/domain/tracking";

// Fiktivt testområde (400 × 300 m). Se bollplockare-geo.test.ts.
const SW: [number, number] = [59.0, 15.0];
const NW = offsetPoint(SW, 300, 0) as [number, number];
const NE = offsetPoint(NW, 400, 90) as [number, number];
const SE = offsetPoint(NE, 300, 180) as [number, number];
const RECT: Ring = [SW, NW, NE, SE];
const CFG: PositionConfig = { rings: [RECT], marginM: 40, maxAccuracyM: 50, staleAfterSeconds: 120 };

const NOW = new Date("2026-11-24T19:45:00Z");
const inside = interiorPoint([RECT]);
const east = (m: number) => offsetPoint(offsetPoint(SE, 150, 0), m, 90) as [number, number];
const pos = (p: readonly [number, number], accuracyM = 8, fixAt: Date | null = null): PositionSample => ({ kind: "position", lat: p[0], lng: p[1], accuracyM, fixAt });

describe("assessPosition: en enda mätning vid in- eller utcheckning", () => {
  it("inom området och inom säkerhetsmarginalen är på plats; utanför marginalen är utanför, med avstånd", () => {
    expect(assessPosition(pos(inside), NOW, CFG)).toMatchObject({ status: "INSIDE", distanceM: 0 });
    expect(assessPosition(pos(east(25)), NOW, CFG)).toMatchObject({ status: "MARGIN" });
    const out = assessPosition(pos(east(120)), NOW, CFG);
    expect(out.status).toBe("OUTSIDE");
    expect(out.status === "OUTSIDE" && Math.round(out.distanceM)).toBe(120);
  });

  it("för dålig noggrannhet, gammal mätning och ogiltig position är osäkra, aldrig 'utanför'", () => {
    expect(assessPosition(pos(east(500), 300), NOW, CFG)).toMatchObject({ status: "UNRELIABLE", reason: "ACCURACY", accuracyM: 300 });
    expect(assessPosition(pos(inside, 8, new Date(NOW.getTime() - 10 * 60_000)), NOW, CFG)).toMatchObject({ status: "UNRELIABLE", reason: "STALE" });
    expect(assessPosition(pos(inside, 8, new Date(NOW.getTime() - 60_000)), NOW, CFG)).toMatchObject({ status: "INSIDE" });
    expect(assessPosition({ kind: "position", lat: 999, lng: 0, accuracyM: 5, fixAt: null }, NOW, CFG)).toMatchObject({ status: "UNRELIABLE", reason: "INVALID" });
    expect(assessPosition({ kind: "position", lat: 59, lng: 15, accuracyM: -1, fixAt: null }, NOW, CFG)).toMatchObject({ status: "UNRELIABLE", reason: "INVALID" });
  });

  it("noggrannheten räknas in: en mätning nära gränsen med stor osäkerhet bedöms till förmån för personen", () => {
    expect(assessPosition(pos(east(45), 30), NOW, CFG).status).not.toBe("OUTSIDE");
  });

  it("nekad åtkomst och saknad signal ger ingen position", () => {
    expect(assessPosition({ kind: "problem", problem: "DENIED" }, NOW, CFG)).toEqual({ status: "NO_POSITION", problem: "DENIED" });
    expect(assessPosition({ kind: "problem", problem: "TIMEOUT" }, NOW, CFG)).toEqual({ status: "NO_POSITION", problem: "TIMEOUT" });
  });
});
