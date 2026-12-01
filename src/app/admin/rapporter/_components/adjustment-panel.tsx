"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import { type MonthState, addAdjustmentAction } from "../actions";

/** Justera en enskild persons tid i en låst månad utan att öppna hela månaden. Justeringen kan inte tas bort: ett misstag rättas med en ny åt andra hållet. */
export function AdjustmentForm({ month, last, employees }: { month: string; last: string; employees: { id: string; name: string }[] }) {
  const [state, action] = useActionState<MonthState, FormData>(addAdjustmentAction, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="m" value={month} />
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="success">{state.ok}</Notice> : null}
      <div className="grid max-w-xl gap-3">
        <div>
          <Label htmlFor="adj-emp">Person</Label>
          <select id="adj-emp" name="employeeId" required defaultValue="" className="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm">
            <option value="" disabled>Välj…</option>
            {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </div>
        <div className="flex gap-2">
          <div className="w-44">
            <Label htmlFor="adj-sign">Vad vill du göra?</Label>
            <select id="adj-sign" name="sign" defaultValue="plus" className="h-10 w-full rounded-lg border border-line bg-white px-2 text-sm">
              <option value="plus">Lägg till tid</option>
              <option value="minus">Dra av tid</option>
            </select>
          </div>
          <div className="flex-1">
            <Label htmlFor="adj-min">Minuter</Label>
            <Input id="adj-min" name="minutes" inputMode="numeric" required placeholder="30" autoComplete="off" />
          </div>
        </div>
        <div>
          <Label htmlFor="adj-date">Vilken dag gäller det?</Label>
          <Input id="adj-date" name="date" type="date" defaultValue={last} min={`${month}-01`} max={last} required />
        </div>
        <div>
          <Label htmlFor="adj-reason">Varför? (krävs)</Label>
          <Input id="adj-reason" name="reason" required minLength={5} maxLength={300} autoComplete="off" placeholder="t.ex. glömd timme 14 okt" />
        </div>
      </div>
      <div><SubmitButton variant="secondary" pendingText="Sparar…">Spara justering</SubmitButton></div>
    </form>
  );
}
