"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import { type MonthState, decideOvertimeAction, updateTimeRulesAction } from "../actions";

/** En rapport om extra tid: Admin godkänner med ett tryck, eller skriver en anledning och nekar. */
export function OvertimeDecisionRow({ id, name, label, minutes, note }: { id: string; name: string; label: string; minutes: number; note: string | null }) {
  const [state, action] = useActionState<MonthState, FormData>(decideOvertimeAction, {});
  return (
    <li className="flex flex-col gap-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <b>{name}</b>
        <span className="first-letter:uppercase">{label}</span>
        <span className="font-medium">{minutes} min extra</span>
      </div>
      {note ? <p className="max-w-full break-words [overflow-wrap:anywhere] text-ink-muted italic">{note}</p> : null}
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="success">{state.ok}</Notice> : null}
      {state.ok ? null : (
        <form action={action} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="id" value={id} />
          <SubmitButton name="decision" value="approve" size="sm" pendingText="Godkänner…">Godkänn</SubmitButton>
          <Input name="comment" placeholder="Anledning (krävs om du nekar)" maxLength={300} className="h-9 max-w-xs flex-1 text-sm" aria-label="Anledning" />
          <Button type="submit" name="decision" value="deny" size="sm" variant="secondary">Neka</Button>
        </form>
      )}
    </li>
  );
}

/** Regeln för obetald rast. Gäller pass som registreras efter ändringen. */
export function TimeRulesForm({ afterHours, breakMinutes }: { afterHours: number; breakMinutes: number }) {
  const [state, action] = useActionState<MonthState, FormData>(updateTimeRulesAction, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="success">{state.ok}</Notice> : null}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-40">
          <Label htmlFor="tr-after">Pass på minst (timmar)</Label>
          <Input id="tr-after" name="afterHours" inputMode="decimal" defaultValue={afterHours || ""} placeholder="5" />
        </div>
        <div className="w-40">
          <Label htmlFor="tr-break">får rast (minuter)</Label>
          <Input id="tr-break" name="breakMinutes" inputMode="numeric" defaultValue={breakMinutes || ""} placeholder="30" />
        </div>
        <SubmitButton variant="secondary" pendingText="Sparar…">Spara</SubmitButton>
      </div>
      <p className="text-xs text-ink-muted">Lämna båda tomma för ingen automatisk rast. Du kan alltid ändra rasten för ett enskilt pass när du korrigerar tiden.</p>
    </form>
  );
}
