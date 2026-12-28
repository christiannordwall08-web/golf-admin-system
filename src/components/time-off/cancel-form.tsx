"use client";

import { useActionState } from "react";
import { ConfirmSubmitButton } from "@/components/ui/confirm-submit-button";
import { type CancelState, cancelTimeOffAction } from "./actions";

/** "Avbryt" på en ansökan: frågar först (en godkänd ledighet går inte att få tillbaka), visar laddning och fel. */
export function CancelTimeOffForm({ id, approved }: { id: string; approved: boolean }) {
  const [state, action] = useActionState<CancelState, FormData>(cancelTimeOffAction, {});
  return (
    <form action={action} className="ml-auto flex flex-col items-end gap-1">
      <input type="hidden" name="id" value={id} />
      <ConfirmSubmitButton
        variant="ghost"
        size="sm"
        pendingText="Avbryter…"
        confirmText={approved ? "Vill du avbryta din godkända ledighet? Admin får en notis, och det går inte att ångra." : "Vill du avbryta ansökan? Admin får en notis."}
      >
        Avbryt
      </ConfirmSubmitButton>
      {state.error ? <span role="alert" className="text-xs text-danger-700">{state.error}</span> : null}
    </form>
  );
}
