import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_ACTION_LABEL } from "@/domain/audit-labels";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === "generated") return [];
    return statSync(p).isDirectory() ? sourceFiles(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe("revisionsloggens etiketter", () => {
  it("varje händelse som koden skriver har ett svenskt namn (annars visas en rå kod för admin)", () => {
    const used = new Set<string>();
    for (const f of sourceFiles(join(process.cwd(), "src"))) {
      for (const m of readFileSync(f, "utf8").matchAll(/action:\s*(?:[^"'`]*\?\s*)?"([A-Z][A-Z_]+)"(?:\s*:\s*"([A-Z][A-Z_]+)")?/g)) {
        used.add(m[1]);
        if (m[2]) used.add(m[2]);
      }
    }
    expect(used.size).toBeGreaterThan(25); // regeln hittar händelserna i koden
    const ignore = new Set(["DEV_PREVIEW_PROFILE_CREATED"]); // bara i lokal förhandsvisning
    const missing = [...used].filter((a) => !AUDIT_ACTION_LABEL[a] && !ignore.has(a)).sort();
    expect(missing).toEqual([]);
  });
});
