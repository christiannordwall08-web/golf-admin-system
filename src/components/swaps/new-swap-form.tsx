"use client";

import { useActionState, useState, useTransition } from "react";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Loader2 } from "lucide-react";
import { genitive } from "@/domain/names";
import type { WorkCategory } from "@/domain/roles";
import { type SwapFormState, createSwapAction } from "./actions";

type Opt = { id: string; label: string };
type ColleagueShift = Opt & { employeeId: string };

const EVERYONE = "ALLA";
const ADMIN = "ADMIN";

/**
 * Formulär för passbyte, i den ordning man tänker: vilket pass, vem frågar du, och vad frågar du. Man kan be en kollega
 * ta passet, eller byta mot ett av kollegans pass. Formuläret översätter valen till de fyra sorterna i tjänsten
 * (DIRECT, EXCHANGE, OPEN, CHANGE). Servern kontrollerar allt; formuläret hjälper bara till att välja rätt uppgifter.
 */
export function NewSwapForm({ category, shifts, colleagues, colleagueShifts, shiftId }: { category: WorkCategory; shifts: Opt[]; colleagues: Opt[]; colleagueShifts: ColleagueShift[]; shiftId?: string }) {
  const [state, action, pending] = useActionState<SwapFormState, FormData>(createSwapAction, {});
  const [, startTransition] = useTransition();
  const [target, setTarget] = useState<string>(""); // kollegans id, ALLA eller ADMIN
  const [ask, setAsk] = useState<"TAKE" | "SWAP">("TAKE");

  const colleague = colleagues.find((c) => c.id === target) ?? null;
  const theirShifts = colleague ? colleagueShifts.filter((s) => s.employeeId === colleague.id) : [];
  const kind = target === EVERYONE ? "OPEN" : target === ADMIN ? "CHANGE" : colleague ? (ask === "SWAP" ? "EXCHANGE" : "DIRECT") : "";
  const first = colleague?.label.split(" ")[0] ?? "";
  const submitText = target === EVERYONE ? "Skicka till alla kollegor" : target === ADMIN ? "Skicka till Admin" : colleague ? `Skicka till ${first}` : "Skicka förfrågan";
  const messageLabel = colleague ? `Meddelande till ${first} (krävs)` : "Anledning (krävs)";

  return (
    // onSubmit (inte action): React nollställer annars alla fält efter ett felmeddelande, så att man får skriva allt igen.
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
      className="flex flex-col gap-5"
    >
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      <input type="hidden" name="category" value={category} />
      <input type="hidden" name="kind" value={kind} />
      {kind === "DIRECT" ? <input type="hidden" name="proposedEmployeeId" value={colleague!.id} /> : null}

      <div>
        <Label htmlFor="shiftId">1. Vilket pass vill du bli av med?</Label>
        <Select id="shiftId" name="shiftId" defaultValue={shiftId ?? shifts[0]?.id} required>
          {shifts.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </Select>
      </div>

      <div>
        <Label htmlFor="target">2. Vem vill du fråga?</Label>
        <Select id="target" value={target} onChange={(e) => { setTarget(e.target.value); setAsk("TAKE"); }} required>
          <option value="">Välj kollega…</option>
          {colleagues.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          <option value={EVERYONE}>Alla kollegor (den första som tackar ja tar passet)</option>
          <option value={ADMIN}>Ingen kollega, be Admin om en ändring</option>
        </Select>
      </div>

      {colleague ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">3. Vad vill du fråga {first}?</legend>
          <label className="flex cursor-pointer gap-3 rounded-xl border border-line bg-white p-3 has-[:checked]:border-brand-600 has-[:checked]:bg-brand-50">
            <input type="radio" name="ask" value="TAKE" checked={ask === "TAKE"} onChange={() => setAsk("TAKE")} className="mt-1" />
            <span><span className="block text-sm font-semibold">Kan du ta mitt pass?</span><span className="block text-xs text-ink-muted">{first} tar passet och du slipper det. Inget byte mot ett annat pass.</span></span>
          </label>
          <label className="flex cursor-pointer gap-3 rounded-xl border border-line bg-white p-3 has-[:checked]:border-brand-600 has-[:checked]:bg-brand-50">
            <input type="radio" name="ask" value="SWAP" checked={ask === "SWAP"} onChange={() => setAsk("SWAP")} className="mt-1" />
            <span><span className="block text-sm font-semibold">Kan vi byta pass?</span><span className="block text-xs text-ink-muted">{first} tar ditt pass och du tar ett av {genitive(first)} pass i stället.</span></span>
          </label>
        </fieldset>
      ) : null}

      {kind === "EXCHANGE" ? (
        theirShifts.length === 0 ? (
          <Notice tone="warning">{first} har inga kommande publicerade pass att byta mot. Be {first} i stället ta ditt pass.</Notice>
        ) : (
          <div>
            <Label htmlFor="counterShiftId">Vilket av {genitive(first)} pass tar du i stället?</Label>
            <Select id="counterShiftId" name="counterShiftId" required defaultValue="">
              <option value="">Välj {genitive(first)} pass…</option>
              {theirShifts.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </Select>
          </div>
        )
      ) : null}

      <div>
        <Label htmlFor="reason">{messageLabel}</Label>
        <textarea id="reason" name="reason" required minLength={3} maxLength={500} rows={3} className="w-full rounded-lg border border-field bg-white px-3 py-2 text-sm" placeholder="Kort förklaring, till exempel varför du inte kan jobba" />
      </div>

      <p className="text-xs text-ink-muted">
        {colleague ? `${first} får en notis och svarar ja eller nej. ` : ""}Inget ändras i schemat förrän Admin har godkänt.
      </p>
      <Button type="submit" size="lg" disabled={pending || !kind || (kind === "EXCHANGE" && theirShifts.length === 0)}>
        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
        {pending ? "Skickar…" : submitText}
      </Button>
    </form>
  );
}
