"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

type Person = { id: string; name: string; hasAccount: boolean };

/**
 * Vilka ska ingå i förslaget? Alla aktiva i gruppen som kryssrutor: klicka i alla eller bara några. "Välj alla" och "Ingen" gör det snabbt.
 * Skickar `pers` (en per vald person) och `perssatt=1`, så att servern vet att listan visades även om ingen är vald.
 */
export function PersonPicker({ people, selected, groupLabel }: { people: Person[]; selected: string[]; groupLabel: string }) {
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(selected));
  const all = chosen.size === people.length && people.length > 0;
  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">Vilka ska ingå? ({chosen.size} av {people.length} valda)</legend>
      <input type="hidden" name="perssatt" value="1" />
      {people.length === 0 ? (
        <p className="text-sm text-ink-muted">Det finns inga aktiva {groupLabel} att välja bland.</p>
      ) : (
        <>
          <div className="mb-2 flex flex-wrap gap-2 text-sm">
            <button type="button" onClick={() => setChosen(new Set(people.map((p) => p.id)))} aria-pressed={all} className={cn("rounded-full border px-3 py-1 font-medium", all ? "border-brand-600 bg-brand-50 text-brand-800" : "border-line bg-white text-ink-muted hover:bg-brand-50")}>
              Välj alla
            </button>
            <button type="button" onClick={() => setChosen(new Set())} className="rounded-full border border-line bg-white px-3 py-1 font-medium text-ink-muted hover:bg-brand-50">
              Ingen
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {people.map((p) => (
              <label key={p.id} className="flex min-h-11 items-center gap-2 rounded-full border border-line bg-white px-4 text-sm has-[:checked]:border-brand-600 has-[:checked]:bg-brand-50">
                <input type="checkbox" name="pers" value={p.id} checked={chosen.has(p.id)} onChange={() => toggle(p.id)} className="size-4 accent-brand-700" />
                {p.name}
                {p.hasAccount ? null : <span className="text-xs text-ink-muted">(inget konto)</span>}
              </label>
            ))}
          </div>
        </>
      )}
    </fieldset>
  );
}
