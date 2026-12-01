import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDaysToDateString, localToInstant } from "@/domain/time";
import { type Pt, interiorPoint, offsetPoint } from "@/modules/bollplockare/domain/geo";

/**
 * Verktyg för månadssimuleringen: simulerad klocka, ett fiktivt arbetsområde och en rapport som samlar vad som funkar,
 * vad som är fel och vad som bör bli bättre. Inga riktiga namn eller koordinater: allt här är påhittat.
 */

/** Simulerad tidpunkt i Stockholm-tid: at("2026-10-06", "19:45", 30). */
export const at = (date: string, time: string, sec = 0): Date => new Date(localToInstant(date, time).getTime() + sec * 1000);
export const addMin = (d: Date, minutes: number, sec = 0): Date => new Date(d.getTime() + minutes * 60_000 + sec * 1000);

/** 1 = måndag … 7 = söndag. */
export const weekdayOf = (date: string): number => ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
export const isWeekend = (date: string) => weekdayOf(date) >= 6;

export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDaysToDateString(d, 1)) out.push(d);
  return out;
}

// Fiktivt arbetsområde, 400 × 300 m, endast för simuleringen.
const SW: Pt = [59.0, 15.0];
const NW = offsetPoint(SW, 300, 0);
const NE = offsetPoint(NW, 400, 90);
const SE = offsetPoint(NE, 300, 180);
export const RING: Pt[] = [SW, NW, NE, SE];
export const INSIDE: Pt = interiorPoint([RING]);
/** En punkt `m` meter öster om områdets östra gräns. */
export const east = (m: number): Pt => offsetPoint(offsetPoint(SE, 150, 0), m, 90);
export const FAR_AWAY: Pt = [60.5, 17.0];
export const pos = (p: Pt, accuracyM = 8) => ({ kind: "position" as const, lat: p[0], lng: p[1], accuracyM, fixAt: null });
export const LOST = { kind: "problem" as const, problem: "UNAVAILABLE" as const };

export type Finding = { kind: "ok" | "bug" | "better"; area: string; text: string };

/** Samlar iakttagelser och skriver en rapport (markdown) när simuleringen är klar. */
export class Report {
  readonly items: Finding[] = [];
  readonly stats: Record<string, number> = {};
  note(kind: Finding["kind"], area: string, text: string) {
    this.items.push({ kind, area, text });
  }
  count(key: string, by = 1) {
    this.stats[key] = (this.stats[key] ?? 0) + by;
  }
  write(): string {
    const group = (k: Finding["kind"], title: string) => {
      const rows = this.items.filter((i) => i.kind === k);
      return rows.length ? `## ${title} (${rows.length})\n\n${rows.map((i) => `- **${i.area}:** ${i.text}`).join("\n")}\n` : "";
    };
    const stats = Object.entries(this.stats).sort().map(([k, v]) => `- ${k}: ${v}`).join("\n");
    const md = `# Testmånad oktober 2026: rapport\n\n## Siffror\n\n${stats}\n\n${group("bug", "Fel som hittades")}\n${group("better", "Bör bli bättre")}\n${group("ok", "Fungerar")}`;
    // Fast sökväg (kan styras med SIM_REPORT) så att rapporten alltid går att hitta efter en körning.
    const file = process.env.SIM_REPORT ?? join(tmpdir(), "golf-sim-rapport.md");
    writeFileSync(file, md);
    return file;
  }
}
