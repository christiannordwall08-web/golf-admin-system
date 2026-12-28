"use client";

import { useActionState } from "react";
import { type DecideState, decideTimeOffAction } from "@/components/time-off/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { type ReleaseSummary, keptShiftsText, releaseCheckboxText } from "@/domain/time-off";

/**
 * Godkänn eller neka. Ett nej kräver en kort anledning som personen ser.
 * Har personen pass under perioden: förvalt tas de bort när du godkänner. Texten säger exakt vad som händer med varje
 * sorts pass (publicerade läggs ut som lediga pass, utkast tas bara bort, pass som börjat rörs inte).
 */
export function DecideForm({ id, summary }: { id: string; summary: ReleaseSummary }) {
  const release = releaseCheckboxText(summary);
  const kept = keptShiftsText(summary);
  const [state, action] = useActionState<DecideState, FormData>(decideTimeOffAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="success">{state.ok}</Notice> : null}
      {release ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="releaseShifts" defaultChecked className="mt-0.5 size-4" />
          <span>
            {release}
            {summary.release > 0 ? <span className="block text-ink-muted">De som kan jobba då får en notis om de lediga passen.</span> : null}
          </span>
        </label>
      ) : null}
      {kept ? <p className="text-xs text-warning-700">{kept}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Input name="comment" maxLength={300} placeholder="Kommentar (krävs om du nekar)" aria-label="Kommentar" autoComplete="off" className="min-w-56 flex-1" />
        <Button type="submit" name="decision" value="approve">Godkänn</Button>
        <Button type="submit" name="decision" value="deny" variant="danger">Neka</Button>
      </div>
    </form>
  );
}
