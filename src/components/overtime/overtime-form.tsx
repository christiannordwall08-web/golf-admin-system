"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import type { WorkCategory } from "@/domain/roles";
import { type OvertimeState, createOvertimeAction } from "./actions";

export function OvertimeForm({ category, shifts }: { category: WorkCategory; shifts: { id: string; label: string }[] }) {
  const [state, action] = useActionState<OvertimeState, FormData>(createOvertimeAction, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="category" value={category} />
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="success">{state.ok}</Notice> : null}
      <div>
        <Label htmlFor="ot-shift">Vilket pass?</Label>
        <select id="ot-shift" name="shiftId" required defaultValue="" className="h-11 w-full rounded-lg border border-field bg-white px-3 text-base sm:h-10 sm:text-sm">
          <option value="" disabled>Välj pass…</option>
          {shifts.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </div>
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
        <div>
          <Label htmlFor="ot-min">Hur många minuter extra?</Label>
          <Input id="ot-min" name="minutes" type="number" inputMode="numeric" min={5} max={480} required placeholder="30" />
        </div>
        <div>
          <Label htmlFor="ot-note">Varför?</Label>
          <Input id="ot-note" name="note" required maxLength={300} placeholder="till exempel: kassan stämde inte" />
        </div>
      </div>
      <div><SubmitButton pendingText="Skickar…">Skicka till Admin</SubmitButton></div>
    </form>
  );
}
