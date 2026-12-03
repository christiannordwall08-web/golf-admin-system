import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDaysToDateString, localToInstant } from "@/domain/time";

/**
 * Verktyg för månadssimuleringen: simulerad klocka och en rapport som samlar vad som funkar,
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
