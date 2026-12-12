"use client";

import { useActionState, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import { WEEKDAYS_SHORT, buildMonthGrid } from "@/domain/calendar";
import type { WorkCategory } from "@/domain/roles";
import { cn } from "@/lib/utils";
import { type AvailabilityState, saveAvailabilityAction } from "./actions";

type Mode = "cannot" | "prefer";

/**
 * Önskemål för en månad. Man väljer först vad man markerar ("Kan inte" eller "Vill gärna") och trycker sedan på dagarna.
 * Tryck igen för att ta bort. Dagar med godkänd ledighet visas som "Ledig".
 */
export function AvailabilityForm({
  category,
  year,
  month,
  monthLabel,
  initial,
}: {
  category: WorkCategory;
  year: number;
  month: number;
  monthLabel: string;
  initial: { cannot: string[]; prefer: string[]; wantedShifts: number | null; note: string; submitted: boolean };
}) {
  const [state, action] = useActionState<AvailabilityState, FormData>(saveAvailabilityAction, {});
  const [mode, setMode] = useState<Mode>("cannot");
  const [cannot, setCannot] = useState(new Set(initial.cannot));
  const [prefer, setPrefer] = useState(new Set(initial.prefer));
  const grid = buildMonthGrid({ year, month }, new Date());

  // Funktionella uppdateringar: två snabba tryck i rad får aldrig skriva över varandra.
  const without = (date: string) => (set: Set<string>) => {
    const next = new Set(set);
    next.delete(date);
    return next;
  };
  const toggle = (date: string) => {
    const flip = (set: Set<string>) => {
      const next = new Set(set);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    };
    if (mode === "cannot") {
      setCannot(flip);
      setPrefer(without(date));
    } else {
      setPrefer(flip);
      setCannot(without(date));
    }
  };

  const pill = (m: Mode, label: string, tone: string) => (
    <button
      type="button"
      onClick={() => setMode(m)}
      aria-pressed={mode === m}
      className={cn("min-h-11 rounded-full border px-4 text-sm font-medium", mode === m ? tone : "border-field bg-white text-ink-muted hover:bg-brand-50")}
    >
      {label}
    </button>
  );

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="category" value={category} />
      <input type="hidden" name="year" value={year} />
      <input type="hidden" name="month" value={month} />
      <input type="hidden" name="cannot" value={[...cannot].sort().join(",")} />
      <input type="hidden" name="prefer" value={[...prefer].sort().join(",")} />
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="success">{state.ok}</Notice> : null}

      <div>
        <p className="mb-2 text-sm font-medium">1. Vad vill du markera?</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Vad vill du markera">
          {pill("cannot", "Dagar jag inte kan", "border-danger-200 bg-danger-50 text-danger-700")}
          {pill("prefer", "Dagar jag gärna jobbar", "border-emerald-300 bg-emerald-50 text-emerald-800")}
        </div>
      </div>

      <div>
        <p className="mb-2 text-sm font-medium">2. Tryck på dagarna i {monthLabel}</p>
        <div className="grid grid-cols-7 gap-1 text-center text-xs text-ink-muted" aria-hidden>
          {WEEKDAYS_SHORT.map((d) => <span key={d}>{d}</span>)}
        </div>
        <div className="mt-1 flex flex-col gap-1">
          {grid.map((week, i) => (
            <div key={i} className="grid grid-cols-7 gap-1">
              {week.map((d) =>
                !d.inMonth ? (
                  <span key={d.date} />
                ) : (
                  <button
                    key={d.date}
                    type="button"
                    onClick={() => toggle(d.date)}
                    aria-pressed={cannot.has(d.date) || prefer.has(d.date)}
                    aria-label={`${d.day}: ${cannot.has(d.date) ? "kan inte" : prefer.has(d.date) ? "gärna" : "ingen markering"}`}
                    className={cn(
                      "min-h-11 rounded-lg border text-sm tabular-nums",
                      cannot.has(d.date) ? "border-2 border-danger-700 bg-danger-50 font-semibold text-danger-700" : prefer.has(d.date) ? "border-2 border-dashed border-brand-700 bg-brand-50 font-semibold text-brand-800" : "border-field bg-white hover:bg-brand-50",
                    )}
                  >
                    {d.day}
                    {/* Tecken så att valet syns utan färg: ✕ = kan inte, ✓ = gärna. */}
                    {cannot.has(d.date) ? <span aria-hidden className="block text-xs leading-none">✕</span> : prefer.has(d.date) ? <span aria-hidden className="block text-xs leading-none">✓</span> : null}
                  </button>
                ),
              )}
            </div>
          ))}
        </div>
        <p className="mt-2 flex flex-wrap gap-x-4 text-xs text-ink-muted">
          <span><span aria-hidden className="mr-1 font-semibold text-danger-700">✕</span>Kan inte ({cannot.size})</span>
          <span><span aria-hidden className="mr-1 font-semibold text-brand-800">✓</span>Gärna ({prefer.size})</span>
          <span>Omarkerade dagar går bra att jobba.</span>
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="wantedShifts">3. Hur många pass vill du ha? (valfritt)</Label>
          <Input id="wantedShifts" name="wantedShifts" type="number" min={0} max={31} inputMode="numeric" defaultValue={initial.wantedShifts ?? ""} placeholder="till exempel 6" />
        </div>
        <div>
          <Label htmlFor="availability-note">Något mer Admin ska veta? (valfritt)</Label>
          <Input id="availability-note" name="note" maxLength={300} defaultValue={initial.note} placeholder="till exempel: hellre helger" />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingText="Sparar…">{initial.submitted ? "Spara ändringar" : "Skicka in önskemål"}</SubmitButton>
        {initial.submitted && !state.ok ? <span className="text-xs text-ink-muted">Du har redan skickat in önskemål. Du kan ändra dem här.</span> : null}
      </div>
    </form>
  );
}
