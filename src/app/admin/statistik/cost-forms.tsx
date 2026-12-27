"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { SubmitButton } from "@/components/ui/submit-button";
import { type StatsFormState, addCostAction, saveSeasonAction } from "./actions";

const MONTHS = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"];

/** Registrera en kostnad (exklusive moms) för en månad och verksamhetsdel. 0 kr betyder "inga kostnader den månaden". */
export function CostForm({ months, defaultMonth }: { months: { value: string; label: string }[]; defaultMonth: string }) {
  const [state, action] = useActionState<StatsFormState, FormData>(addCostAction, {});
  return (
    <form key={state.nonce ?? "form"} action={action} className="flex flex-col gap-4">
      {state.ok ? <Notice tone="success">{state.message}</Notice> : null}
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <Label htmlFor="cost-month">Månad</Label>
          <Select id="cost-month" name="month" defaultValue={defaultMonth}>
            {months.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="cost-category">Verksamhet</Label>
          <Select id="cost-category" name="category" defaultValue="GOLFSHOP">
            <option value="GOLFSHOP">Golfshoppen</option>
            <option value="BOLLPLOCKARE">Rangen</option>
          </Select>
        </div>
        <div>
          <Label htmlFor="cost-kind">Typ</Label>
          <Select id="cost-kind" name="kind" defaultValue="PURCHASES">
            <option value="PURCHASES">Varuinköp</option>
            <option value="OTHER">Övriga kostnader</option>
          </Select>
        </div>
        <div>
          <Label htmlFor="cost-amount">Belopp utan moms (kr)</Label>
          <Input id="cost-amount" name="amount" inputMode="decimal" autoComplete="off" placeholder="t.ex. 45 000" required />
        </div>
      </div>
      <div>
        <Label htmlFor="cost-note">Anteckning (valfritt)</Label>
        <Input id="cost-note" name="note" maxLength={200} placeholder="t.ex. inköp av bollar, hyra" />
      </div>
      <SubmitButton pendingText="Sparar…" className="w-full sm:w-auto">Registrera kostnad</SubmitButton>
    </form>
  );
}

/** Säsongens första och sista dag (gäller varje år). */
export function SeasonForm({ season }: { season: { startMonth: number; startDay: number; endMonth: number; endDay: number } }) {
  const [state, action] = useActionState<StatsFormState, FormData>(saveSeasonAction, {});
  const pick = (name: string, value: number) => (
    <Select name={name} defaultValue={String(value)} aria-label={name.startsWith("s") ? "Säsong börjar" : "Säsong slutar"} className="min-w-0">
      {MONTHS.map((m, i) => (
        <option key={m} value={i + 1}>{m}</option>
      ))}
    </Select>
  );
  return (
    <form action={action} className="flex flex-col gap-4" key={state.nonce ?? "form"}>
      {state.ok ? <Notice tone="success">{state.message}</Notice> : null}
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="sd">Säsongen börjar</Label>
          <div className="grid grid-cols-[5rem_1fr] gap-2">
            <Input id="sd" name="sd" type="number" min={1} max={31} defaultValue={season.startDay} />
            {pick("sm", season.startMonth)}
          </div>
        </div>
        <div>
          <Label htmlFor="ed">Säsongen slutar</Label>
          <div className="grid grid-cols-[5rem_1fr] gap-2">
            <Input id="ed" name="ed" type="number" min={1} max={31} defaultValue={season.endDay} />
            {pick("em", season.endMonth)}
          </div>
        </div>
      </div>
      <SubmitButton pendingText="Sparar…" variant="secondary" className="w-full sm:w-auto">Spara säsong</SubmitButton>
    </form>
  );
}
