"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { type SickState, reportSickAction } from "@/app/sick-action";

/** Sjukanmälan med en knapp. Inga frågor om orsak: systemet sparar bara att du inte kan jobba. */
export function SickButton({ category }: { category: "GOLFSHOP" | "BOLLPLOCKARE" }) {
  const [state, action, pending] = useActionState<SickState, FormData>(reportSickAction, {});
  const confirmFor = (label: string) => (e: React.MouseEvent) => {
    if (!window.confirm(`Anmäla att du inte kan jobba ${label}? Dina pass ${label} släpps så att någon annan kan ta dem.`)) e.preventDefault();
  };
  return (
    <div className="mt-6 flex flex-col gap-2">
      <form action={action} className="flex flex-wrap gap-2">
        <input type="hidden" name="category" value={category} />
        <Button type="submit" name="day" value="today" variant="secondary" disabled={pending} onClick={confirmFor("idag")}>Jag är sjuk idag</Button>
        <Button type="submit" name="day" value="tomorrow" variant="secondary" disabled={pending} onClick={confirmFor("imorgon")}>Jag är sjuk imorgon</Button>
      </form>
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.done ? <Notice tone="success">{state.message}</Notice> : null}
    </div>
  );
}
