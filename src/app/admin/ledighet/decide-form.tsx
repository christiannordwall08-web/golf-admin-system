"use client";

import { useActionState } from "react";
import { type DecideState, decideTimeOffAction } from "@/components/time-off/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";

/** Godkänn eller neka. Ett nej kräver en kort anledning som personen ser. */
export function DecideForm({ id }: { id: string }) {
  const [state, action] = useActionState<DecideState, FormData>(decideTimeOffAction, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={id} />
      {state.error ? <Notice tone="danger" className="w-full">{state.error}</Notice> : null}
      <Input name="comment" maxLength={300} placeholder="Kommentar (krävs om du nekar)" aria-label="Kommentar" autoComplete="off" className="min-w-56 flex-1" />
      <Button type="submit" name="decision" value="approve">Godkänn</Button>
      <Button type="submit" name="decision" value="deny" variant="danger">Neka</Button>
    </form>
  );
}
