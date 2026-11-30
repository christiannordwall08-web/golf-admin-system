"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import { type NewPersonState, createPersonAction } from "../actions";
import type { PersonFormValues } from "../person-form";

type Pay = PersonFormValues["pay"];

const PAY_OPTIONS: { value: Pay; label: string; hint: string }[] = [
  { value: "HOURLY", label: "Timlön", hint: "Ingår i timlön och löneunderlag." },
  { value: "FIXED", label: "Fast månadslön", hint: "Visas som Fast lön och ingår inte i timlönekostnaden." },
  { value: "NONE", label: "Ingår inte i timlön", hint: "Till exempel en administratör som styr över de anställda." },
];

/** Formulär: ny person med inloggning. Koden visas en enda gång efter att kontot skapats. */
export function NewPersonForm() {
  const [state, action] = useActionState<NewPersonState, FormData>(createPersonAction, {});
  const resultRef = useRef<HTMLDivElement>(null);
  // Koden visas högst upp men formuläret ligger längre ned: scrolla så att den syns (den visas bara en gång).
  useEffect(() => {
    if (state.code || state.error) resultRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [state.code, state.error]);

  return (
    <div className="flex flex-col gap-4">
      <div ref={resultRef} className="flex flex-col gap-4">
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? (
        <Notice tone="success" title={state.ok}>
          <p className="mt-1">
            Inloggning för <b>{state.name}</b>: <code className="rounded bg-white px-2 py-1 text-sm">{state.email}</code> och personlig kod{" "}
            <code className="rounded bg-white px-2 py-1 text-base font-semibold tracking-wider select-all">{state.code}</code>
          </p>
          <p className="mt-2">Ge den personliga koden till {state.name}. Den visas bara nu och används som lösenord första gången hen loggar in.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => void navigator.clipboard?.writeText(`E-post: ${state.email}\nKod: ${state.code}`)}>Kopiera inloggningen</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => window.print()}>Skriv ut</Button>
          </div>
        </Notice>
      ) : null}
      </div>
      {/* key: helt tomt formulär efter ett lyckat skapande, så att nästa person kan läggas in direkt. */}
      <PersonFields key={state.code ?? "ny"} action={action} values={state.values} />
    </div>
  );
}

function PersonFields({ action, values }: { action: (formData: FormData) => void; values?: Partial<PersonFormValues> }) {
  const [isAdmin, setIsAdmin] = useState(false);
  const [pay, setPay] = useState<Pay>("HOURLY");
  const has = (c: "GOLFSHOP" | "BOLLPLOCKARE") => values?.workplaces?.includes(c) ?? false;

  return (
    <form action={action} className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-3">
        <div><Label htmlFor="firstName">Förnamn</Label><Input id="firstName" name="firstName" defaultValue={values?.firstName} required maxLength={80} autoComplete="off" /></div>
        <div><Label htmlFor="lastName">Efternamn</Label><Input id="lastName" name="lastName" defaultValue={values?.lastName} required maxLength={80} autoComplete="off" /></div>
        <div><Label htmlFor="email">E-postadress (inloggning)</Label><Input id="email" name="email" type="email" defaultValue={values?.email} required maxLength={254} autoComplete="off" /></div>
      </div>

      <fieldset className="rounded-lg border border-line p-4">
        <legend className="px-1 text-sm font-medium">Arbetsplats</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="workplace" value="GOLFSHOP" defaultChecked={has("GOLFSHOP")} className="size-4 accent-brand-700" /> Golfshop</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="workplace" value="BOLLPLOCKARE" defaultChecked={has("BOLLPLOCKARE")} className="size-4 accent-brand-700" /> Bollplockare</label>
        </div>
        <p className="mt-2 text-xs text-ink-muted">Välj en eller båda. En person med båda väljer själv arbetsplats vid inloggning.</p>
      </fieldset>

      <fieldset className="rounded-lg border border-line p-4">
        <legend className="px-1 text-sm font-medium">Lön</legend>
        <div className="flex flex-col gap-2">
          {PAY_OPTIONS.map((o) => (
            <label key={o.value} className="flex items-start gap-2 text-sm">
              <input type="radio" name="pay" value={o.value} checked={pay === o.value} onChange={() => setPay(o.value)} className="mt-0.5 size-4 accent-brand-700" />
              <span><span className="font-medium">{o.label}</span> <span className="text-ink-muted">· {o.hint}</span></span>
            </label>
          ))}
        </div>
        <div className="mt-3 max-w-xs">
          <Label htmlFor="hourlyRateKr">Startlön (kr per timme, valfritt)</Label>
          <Input id="hourlyRateKr" name="hourlyRateKr" inputMode="decimal" placeholder="t.ex. 150" defaultValue={values?.hourlyRateKr} disabled={pay !== "HOURLY"} autoComplete="off" />
          <p className="mt-1 text-xs text-ink-muted">Lämnas den tom visas Lön saknas tills du anger den. Gäller från idag.</p>
        </div>
      </fieldset>

      <fieldset className="rounded-lg border border-line p-4">
        <legend className="px-1 text-sm font-medium">Behörighet</legend>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            name="isAdmin"
            checked={isAdmin}
            onChange={(e) => {
              setIsAdmin(e.target.checked);
              // En administratör ingår normalt inte i timlön. Går att ändra ovan.
              setPay(e.target.checked ? "NONE" : "HOURLY");
            }}
            className="mt-0.5 size-4 accent-brand-700"
          />
          <span>
            <span className="font-medium">Administratör</span> <span className="text-ink-muted">· styr över de anställda, ser alla löner och kan skapa nya konton</span>
          </span>
        </label>
        {isAdmin ? (
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input type="checkbox" name="receivesDailyClosings" defaultChecked={values?.receivesDailyClosings} className="mt-0.5 size-4 accent-brand-700" />
            <span><span className="font-medium">Tar emot dagsavslut</span> <span className="text-ink-muted">· får notis och bild när personalen skickar in dagen</span></span>
          </label>
        ) : null}
      </fieldset>

      <div>
        <SubmitButton pendingText="Skapar…">Skapa konto och personlig kod</SubmitButton>
      </div>
    </form>
  );
}
