"use client";

import { useActionState } from "react";
import { type DecideState, decideTimeOffAction } from "@/components/time-off/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";

/**
 * Godkänn eller neka. Ett nej kräver en kort anledning som personen ser.
 * Har personen pass under perioden: förvalt tas de bort och läggs ut som lediga pass när du godkänner.
 */
export function DecideForm({ id, conflicts = 0 }: { id: string; conflicts?: number }) {
  const [state, action] = useActionState<DecideState, FormData>(decideTimeOffAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="success">{state.ok}</Notice> : null}
      {conflicts > 0 ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="releaseShifts" defaultChecked className="mt-0.5 size-4" />
          <span>
            Ta bort {conflicts === 1 ? "passet" : `de ${conflicts} passen`} ur personens schema och lägg ut {conflicts === 1 ? "det" : "dem"} som lediga pass när jag godkänner.
            <span className="block text-ink-muted">De som kan jobba då får en notis. Pass som redan börjat rörs inte.</span>
          </span>
        </label>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Input name="comment" maxLength={300} placeholder="Kommentar (krävs om du nekar)" aria-label="Kommentar" autoComplete="off" className="min-w-56 flex-1" />
        <Button type="submit" name="decision" value="approve">Godkänn</Button>
        <Button type="submit" name="decision" value="deny" variant="danger">Neka</Button>
      </div>
    </form>
  );
}
