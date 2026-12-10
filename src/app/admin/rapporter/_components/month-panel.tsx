"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import { type MonthState, approveCleanAction, lockMonthAction, registerScheduledAction, reopenMonthAction } from "../actions";

function Result({ state }: { state: MonthState }) {
  if (state.error) return <Notice tone="danger">{state.error}</Notice>;
  if (state.ok) return <Notice tone="success">{state.ok}</Notice>;
  return null;
}

/** Månadens steg: hämta Golfshops tid från schemat, godkänn, lås. En låst månad kan öppnas igen med anledning. */
export function MonthPanel({ month, locked }: { month: string; locked: boolean }) {
  const [reg, regAction] = useActionState<MonthState, FormData>(registerScheduledAction, {});
  const [app, appAction] = useActionState<MonthState, FormData>(approveCleanAction, {});
  const [lock, lockAction] = useActionState<MonthState, FormData>(lockMonthAction, {});
  const [reopen, reopenAction] = useActionState<MonthState, FormData>(reopenMonthAction, {});

  if (locked) {
    return (
      <form action={reopenAction} className="flex flex-col gap-3">
        <input type="hidden" name="m" value={month} />
        <Result state={reopen} />
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1"><label htmlFor="reason" className="mb-1 block text-sm font-medium">Anledning att öppna månaden igen</label><Input id="reason" name="reason" required minLength={5} maxLength={300} autoComplete="off" /></div>
          <SubmitButton variant="secondary" pendingText="Öppnar…">Öppna månaden igen</SubmitButton>
        </div>
      </form>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Result state={reg} />
      <Result state={app} />
      <Result state={lock} />
      <div className="flex flex-wrap gap-3">
        <form action={regAction}><input type="hidden" name="m" value={month} /><SubmitButton variant="secondary" pendingText="Hämtar…">Steg 1: Hämta golfshopens tid</SubmitButton></form>
        <form action={appAction}><input type="hidden" name="m" value={month} /><SubmitButton variant="secondary" pendingText="Godkänner…">Steg 2: Godkänn allt som ser rätt ut</SubmitButton></form>
        <form action={lockAction}>
          <input type="hidden" name="m" value={month} />
          <SubmitButton pendingText="Stänger månaden…" onClick={(e) => { if (!window.confirm("Stänga månaden för lön? Golfshop-pass som saknar registrering hämtas först. Efter det kan ingen tid ändras. Fel hos enskilda personer rättas därefter med en justering, eller genom att öppna månaden igen (så länge inga justeringar finns).")) e.preventDefault(); }}>Steg 3: Stäng månaden för lön</SubmitButton>
        </form>
      </div>
    </div>
  );
}
