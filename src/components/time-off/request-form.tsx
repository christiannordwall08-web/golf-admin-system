"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import type { WorkCategory } from "@/domain/roles";
import { type TimeOffState, createTimeOffAction } from "./actions";

export function TimeOffRequestForm({ category, today }: { category: WorkCategory; today: string }) {
  const [state, action] = useActionState<TimeOffState, FormData>(createTimeOffAction, {});
  const v = state.values;
  // Felet visas överst men knappen ligger längst ned: scrolla så att man ser det.
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.error || state.ok) resultRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [state.error, state.ok]);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="category" value={category} />
      <div ref={resultRef} className="flex flex-col gap-3">
        {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
        {state.ok ? <Notice tone="success">{state.ok}</Notice> : null}
        {state.conflicts && state.conflicts.length > 0 ? (
          <Notice tone="warning" title={`Du har ${state.conflicts.length === 1 ? "ett pass" : `${state.conflicts.length} pass`} de dagarna`}>
            <p className="mt-1">{state.conflicts.join(", ")}. Ansökan tar inte bort passen. Vill du slippa dem?{" "}
              <Link href={state.swapHref ?? "#"} className="font-semibold underline">Be en kollega ta passet</Link>.</p>
          </Notice>
        ) : null}
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Vad gäller det?</legend>
        <div className="flex flex-col gap-2 sm:flex-row sm:gap-6">
          <label className="flex items-start gap-2 text-sm"><input type="radio" name="kind" value="UNAVAILABLE" defaultChecked={v?.kind !== "VACATION"} className="mt-0.5 size-4 accent-brand-700" /><span><b>Kan inte jobba</b><span className="block text-xs text-ink-muted">Du är upptagen vissa dagar.</span></span></label>
          <label className="flex items-start gap-2 text-sm"><input type="radio" name="kind" value="VACATION" defaultChecked={v?.kind === "VACATION"} className="mt-0.5 size-4 accent-brand-700" /><span><b>Semester / ledig</b><span className="block text-xs text-ink-muted">Längre ledighet, till exempel semester.</span></span></label>
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <div><Label htmlFor="startDate">Från (första dagen)</Label><Input id="startDate" name="startDate" type="date" min={today} defaultValue={v?.startDate} required /></div>
        <div><Label htmlFor="endDate">Till (sista dagen)</Label><Input id="endDate" name="endDate" type="date" min={today} defaultValue={v?.endDate} required /></div>
      </div>
      <div><Label htmlFor="timeoff-note">Kommentar (valfri)</Label><Input id="timeoff-note" name="note" maxLength={300} defaultValue={v?.note} autoComplete="off" placeholder="t.ex. bröllop, läkarbesök" /></div>
      <p className="text-xs text-ink-muted">Ansökan ändrar inga pass av sig själv. Har du redan pass de dagarna ordnar du bytet under Passbyten, eller så löser Admin det.</p>
      <div><SubmitButton pendingText="Skickar…">Skicka ansökan</SubmitButton></div>
    </form>
  );
}
