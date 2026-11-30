"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import { type CopyState, copyShiftsAction } from "../actions";

export function CopyForm({ defaults }: { defaults: { from: string; to: string; targetStart: string } }) {
  const [state, action] = useActionState<CopyState, FormData>(copyShiftsAction, {});
  return (
    <form action={action} className="flex flex-col gap-5">
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? (
        <Notice tone="success" title={state.ok}>
          {state.skipped?.length ? (
            <ul className="mt-1 list-disc pl-5">
              {state.skipped.map((s, i) => <li key={`${s.who}${s.date}${i}`}><b>{s.who}</b> {s.date}: {s.reason}</li>)}
            </ul>
          ) : null}
        </Notice>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-4">
        <div>
          <Label htmlFor="category">Schema</Label>
          <select id="category" name="category" defaultValue="GOLFSHOP" className="h-11 w-full rounded-lg border border-line bg-white px-3 text-base shadow-card sm:h-10 sm:text-sm">
            <option value="GOLFSHOP">Golfshop</option>
            <option value="BOLLPLOCKARE">Bollplockare</option>
          </select>
        </div>
        <div><Label htmlFor="from">Kopiera från och med</Label><Input id="from" name="from" type="date" defaultValue={defaults.from} required /></div>
        <div><Label htmlFor="to">till och med</Label><Input id="to" name="to" type="date" defaultValue={defaults.to} required /></div>
        <div><Label htmlFor="targetStart">Börja på</Label><Input id="targetStart" name="targetStart" type="date" defaultValue={defaults.targetStart} required /></div>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="publish" className="size-4 accent-brand-700" /> Publicera direkt (annars blir de utkast som personalen inte ser än)</label>
      <div><SubmitButton pendingText="Kopierar…">Kopiera pass</SubmitButton></div>
    </form>
  );
}
