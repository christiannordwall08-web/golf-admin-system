import { type Ring, classifyPosition, isValidLatLng } from "./geo";

/**
 * Positionskontroll vid incheckning och utcheckning. Ren funktion, testad i tests/unit/bollplockare-tracking.test.ts.
 *
 * Positionen läses EN gång när bollplockaren trycker på knappen. Det finns ingen löpande spårning, inga pauser och inga
 * sparade positioner under passet (se docs/BOLLPLOCKARE-GPS.md). Serverns klocka är enda tidskällan: klientens
 * tidsstämpel används bara för att avgöra om mätningen är gammal.
 */
export type GpsStatus = "NONE" | "INSIDE" | "MARGIN" | "VERIFYING" | "OUTSIDE" | "UNRELIABLE" | "MISSING" | "DENIED";

export type PositionSample =
  | { kind: "position"; lat: number; lng: number; accuracyM: number; /** Klientens tidpunkt för mätningen. */ fixAt: Date | null }
  | { kind: "problem"; problem: "DENIED" | "UNAVAILABLE" | "TIMEOUT" };

export type PositionConfig = {
  rings: readonly Ring[];
  marginM: number;
  /** Sämre noggrannhet än så (meter) räknas som osäker position. */
  maxAccuracyM: number;
  /** En mätning äldre än så (sekunder) räknas som gammal. */
  staleAfterSeconds: number;
};

export type UnreliableReason = "ACCURACY" | "STALE" | "INVALID";

export type PositionVerdict =
  | { status: "INSIDE" | "MARGIN"; distanceM: number; accuracyM: number }
  | { status: "OUTSIDE"; distanceM: number; accuracyM: number }
  | { status: "UNRELIABLE"; reason: UnreliableReason; accuracyM: number | null }
  | { status: "NO_POSITION"; problem: "DENIED" | "UNAVAILABLE" | "TIMEOUT" };

/** Bedömer en enskild mätning mot arbetsområdet. */
export function assessPosition(sample: PositionSample, now: Date, cfg: PositionConfig): PositionVerdict {
  if (sample.kind === "problem") return { status: "NO_POSITION", problem: sample.problem };
  if (!isValidLatLng(sample.lat, sample.lng) || !Number.isFinite(sample.accuracyM) || sample.accuracyM < 0) {
    return { status: "UNRELIABLE", reason: "INVALID", accuracyM: null };
  }
  if (sample.accuracyM > cfg.maxAccuracyM) return { status: "UNRELIABLE", reason: "ACCURACY", accuracyM: sample.accuracyM };
  if (sample.fixAt && (now.getTime() - sample.fixAt.getTime()) / 1000 > cfg.staleAfterSeconds) {
    return { status: "UNRELIABLE", reason: "STALE", accuracyM: sample.accuracyM };
  }
  const c = classifyPosition([sample.lat, sample.lng], cfg.rings, cfg.marginM, sample.accuracyM);
  return { status: c.zone, distanceM: c.distanceM, accuracyM: sample.accuracyM };
}
