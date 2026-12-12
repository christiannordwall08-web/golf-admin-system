"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { genitive } from "@/domain/names";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import {
  type ManageState,
  addWorkplaceAction,
  changeRateAction,
  resetTwoFactorAction,
  setAdminAction,
  setPayTypeAction,
  setPayrollNumberAction,
  setSuggestionAction,
  setStatusAction,
  updateDetailsAction,
} from "../actions";

function Result({ state }: { state: ManageState }) {
  if (state.error) return <Notice tone="danger">{state.error}</Notice>;
  if (state.ok) return <Notice tone="success">{state.ok}</Notice>;
  return null;
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-line pt-5 first:border-t-0 first:pt-0">
      <h3 className="text-sm font-semibold">{title}</h3>
      {hint ? <p className="mt-0.5 mb-3 text-xs text-ink-muted">{hint}</p> : <div className="mb-3" />}
      {children}
    </section>
  );
}

const confirmThen = (text: string) => (e: React.MouseEvent<HTMLButtonElement>) => {
  if (!window.confirm(text)) e.preventDefault();
};

/** Ny timlön från ett datum. Tidigare perioder (och redan arbetade pass) påverkas aldrig. */
export function RateForm({ employeeId, currentRate, today }: { employeeId: string; currentRate: string | null; today: string }) {
  const [state, action] = useActionState<ManageState, FormData>(changeRateAction, {});
  return (
    <Section title="Ändra timlön" hint={currentRate ? `Nuvarande timlön: ${currentRate}. Tid som redan är godkänd behåller sin gamla timlön. Tid som inte är godkänd än räknas med den nya från datumet. I en låst månad kan lönen inte ändras i efterhand.` : "Ingen timlön är satt än."}>
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="employeeId" value={employeeId} />
        <Result state={state} />
        <div className="grid gap-3 sm:grid-cols-3">
          <div><Label htmlFor="hourlyRateKr">Ny timlön (kr/h)</Label><Input id="hourlyRateKr" name="hourlyRateKr" inputMode="decimal" required placeholder="t.ex. 155" autoComplete="off" /></div>
          <div><Label htmlFor="effectiveFrom">Gäller från</Label><Input id="effectiveFrom" name="effectiveFrom" type="date" defaultValue={today} required /></div>
          <div><Label htmlFor="reason">Anledning (valfritt)</Label><Input id="reason" name="reason" maxLength={200} autoComplete="off" /></div>
        </div>
        <div><SubmitButton pendingText="Sparar…" variant="secondary">Spara timlön</SubmitButton></div>
      </form>
    </Section>
  );
}

export function PayTypeForm({ employeeId, pay }: { employeeId: string; pay: "HOURLY" | "FIXED" | "NONE" }) {
  const [state, action] = useActionState<ManageState, FormData>(setPayTypeAction, {});
  const options: [string, string][] = [["HOURLY", "Timlön"], ["FIXED", "Fast månadslön"], ["NONE", "Ingår inte i timlön"]];
  return (
    <Section title="Lönetyp" hint="Fast lön och 'ingår inte' räknas inte in i timlönekostnaden. Timlönehistoriken ändras aldrig.">
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="employeeId" value={employeeId} />
        <Result state={state} />
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {options.map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 text-sm"><input type="radio" name="pay" value={value} defaultChecked={pay === value} className="size-4 accent-brand-700" />{label}</label>
          ))}
          <SubmitButton pendingText="Sparar…" variant="secondary" size="sm">Spara</SubmitButton>
        </div>
      </form>
    </Section>
  );
}

/** Anställningsnumret i lönesystemet. Krävs för PAXml-exporten av en låst månad. */
export function PayrollNumberForm({ employeeId, value }: { employeeId: string; value: string | null }) {
  const [state, action] = useActionState<ManageState, FormData>(setPayrollNumberAction, {});
  return (
    <Section title="Anställningsnummer i lönesystemet" hint="Samma nummer som i lönesystemet (t.ex. Fortnox). Behövs för att exportera löneunderlaget som PAXml.">
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="employeeId" value={employeeId} />
        <Result state={state} />
        <div className="flex flex-wrap items-end gap-3">
          <div><Label htmlFor="payrollEmployeeNumber">Anställningsnummer</Label><Input id="payrollEmployeeNumber" name="payrollEmployeeNumber" defaultValue={value ?? ""} maxLength={20} pattern="[A-Za-z0-9\-]{0,20}" placeholder="t.ex. 12" autoComplete="off" className="w-40" /></div>
          <SubmitButton pendingText="Sparar…" variant="secondary" size="sm">Spara</SubmitButton>
        </div>
      </form>
    </Section>
  );
}

export function DetailsForm({ employeeId, values, hasAccount }: { employeeId: string; values: { firstName: string; lastName: string; email: string; phone: string }; hasAccount: boolean }) {
  const [state, action] = useActionState<ManageState, FormData>(updateDetailsAction, {});
  return (
    <Section title="Uppgifter" hint={hasAccount ? "E-postadressen är också inloggningen. Ändras den loggas personen ut." : "Personen har inget konto än."}>
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="employeeId" value={employeeId} />
        <Result state={state} />
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label htmlFor="firstName">Förnamn</Label><Input id="firstName" name="firstName" defaultValue={values.firstName} required maxLength={80} autoComplete="off" /></div>
          <div><Label htmlFor="lastName">Efternamn</Label><Input id="lastName" name="lastName" defaultValue={values.lastName} required={hasAccount} maxLength={80} autoComplete="off" /></div>
          <div><Label htmlFor="email">E-postadress</Label><Input id="email" name="email" type="email" defaultValue={values.email} required={hasAccount} maxLength={254} autoComplete="off" /></div>
          <div><Label htmlFor="phone">Telefon</Label><Input id="phone" name="phone" type="tel" defaultValue={values.phone} maxLength={40} autoComplete="off" /></div>
        </div>
        <div><SubmitButton pendingText="Sparar…" variant="secondary">Spara uppgifter</SubmitButton></div>
      </form>
    </Section>
  );
}

export function StatusForm({ employeeId, active, endDate, name, isSelf, today, upcomingDates = [] }: { employeeId: string; active: boolean; endDate: string | null; name: string; isSelf: boolean; today: string; upcomingDates?: string[] }) {
  const [state, action] = useActionState<ManageState, FormData>(setStatusAction, {});
  return (
    <Section
      title="Anställning"
      hint={active ? `Att avsluta en anställning raderar inget: personen och all historik finns kvar. Sista dag är sista arbetsdagen: kontot fungerar till och med den dagen och spärras sedan. Kommande pass efter sista dagen släpps som lediga pass.${endDate ? ` Sista dag är satt till ${endDate}.` : ""}` : `Avslutad ${endDate ?? ""}. Du kan aktivera anställningen igen.`}
    >
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="status" value={active ? "INACTIVE" : "ACTIVE"} />
        <Result state={state} />
        {active ? (
          isSelf ? (
            <p className="text-sm text-ink-muted">Du kan inte avsluta din egen anställning.</p>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <div><Label htmlFor="endDate">Sista dag</Label><Input id="endDate" name="endDate" type="date" defaultValue={today} required /></div>
              <Button
                type="submit"
                variant="danger"
                onClick={(e) => {
                  const end = (e.currentTarget.form?.elements.namedItem("endDate") as HTMLInputElement | null)?.value || today;
                  const after = upcomingDates.filter((d) => d > end).length;
                  const text = `Avsluta ${genitive(name)} anställning med sista dag ${end}? ${after > 0 ? `${after} kommande ${after === 1 ? "pass" : "pass"} efter den dagen släpps som lediga pass (utkast ställs in). ` : "Inga kommande pass efter den dagen. "}${end <= today ? "Kontot spärras direkt och personen loggas ut." : "Kontot spärras efter sista dagen."} Historiken finns kvar.`;
                  if (!window.confirm(text)) e.preventDefault();
                }}
              >
                Avsluta anställning
              </Button>
            </div>
          )
        ) : (
          <div><SubmitButton pendingText="Sparar…" variant="secondary">Aktivera anställningen igen</SubmitButton></div>
        )}
      </form>
    </Section>
  );
}

export function AdminForm({ employeeId, isAdmin, hasAccount, isSelf, name }: { employeeId: string; isAdmin: boolean; hasAccount: boolean; isSelf: boolean; name: string }) {
  const [state, action] = useActionState<ManageState, FormData>(setAdminAction, {});
  if (!hasAccount) return null;
  return (
    <Section title="Administratör" hint={isAdmin ? `${name} är administratör: styr över de anställda, ser alla löner och kan skapa konton.` : `${name} är vanlig anställd. Som administratör ser personen alla löner och kan skapa konton.`}>
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="isAdmin" value={isAdmin ? "false" : "true"} />
        <Result state={state} />
        {isAdmin && isSelf ? (
          <p className="text-sm text-ink-muted">Du kan inte ta bort din egen administratörsbehörighet. Be en annan administratör.</p>
        ) : (
          <div>
            <Button type="submit" variant={isAdmin ? "danger" : "secondary"} onClick={confirmThen(isAdmin ? `Ta bort ${genitive(name)} administratörsbehörighet?` : `Gör ${name} till administratör? Personen får se alla löner och kan skapa konton.`)}>
              {isAdmin ? "Ta bort administratörsbehörighet" : "Gör till administratör"}
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}

export function WorkplaceForm({ employeeId, missing, hasAccount }: { employeeId: string; missing: { value: "GOLFSHOP" | "BOLLPLOCKARE"; label: string }[]; hasAccount: boolean }) {
  const [state, action] = useActionState<ManageState, FormData>(addWorkplaceAction, {});
  if (!hasAccount || missing.length === 0) return null;
  return (
    <Section title="Fler arbetsplatser" hint="Lägg till en anställning på den andra arbetsplatsen. Namn, kontakt, lönetyp och nuvarande timlön följer med. Du kan ändra timlönen för den nya arbetsplatsen efteråt.">
      <form action={action} className="flex flex-wrap items-center gap-3">
        <input type="hidden" name="employeeId" value={employeeId} />
        <Result state={state} />
        {missing.map((m) => (
          <label key={m.value} className="flex items-center gap-2 text-sm"><input type="radio" name="category" value={m.value} defaultChecked className="size-4 accent-brand-700" />{m.label}</label>
        ))}
        <SubmitButton pendingText="Lägger till…" variant="secondary" size="sm">Lägg till</SubmitButton>
      </form>
    </Section>
  );
}

/** Nollställer tvåfaktor för någon som tappat telefon och återställningskoder. Bara för andra administratörers konton. */
export function SuggestionForm({ employeeId, name, included, hasAccount }: { employeeId: string; name: string; included: boolean; hasAccount: boolean }) {
  const [state, action] = useActionState<ManageState, FormData>(setSuggestionAction, {});
  return (
    <Section title="Schemaförslag" hint={included ? `${name} ingår i schemaförslag: systemet föreslår pass åt ${name} när du ber om ett förslag. Du bestämmer alltid själv vad som läggs in.` : `Låt systemet föreslå pass åt ${name}. Förslaget är bara ett utkast som du granskar.`}>
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="include" value={included ? "false" : "true"} />
        <Result state={state} />
        {!included && !hasAccount ? <p className="text-sm text-ink-muted">{name} har inget konto än. Skapa ett konto först, så att {name} kan lämna önskemål.</p> : (
          <div><Button type="submit" variant={included ? "secondary" : "primary"}>{included ? "Ta bort från schemaförslag" : "Låt ingå i schemaförslag"}</Button></div>
        )}
      </form>
    </Section>
  );
}

export function TwoFactorResetForm({ employeeId, name, enabled, isSelf }: { employeeId: string; name: string; enabled: boolean; isSelf: boolean }) {
  const [state, action] = useActionState<ManageState, FormData>(resetTwoFactorAction, {});
  if (!enabled || isSelf) return null;
  return (
    <Section title="Tvåfaktor" hint={`${name} har tvåfaktorsinloggning. Har ${name} tappat både telefon och återställningskoder kan du nollställa den. Alla ${genitive(name)} inloggningar avslutas.`}>
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="employeeId" value={employeeId} />
        <Result state={state} />
        <div>
          <Button type="submit" variant="danger" onClick={confirmThen(`Nollställ ${genitive(name)} tvåfaktor? Kontrollera först att det verkligen är ${name} som ber om det.`)}>Nollställ tvåfaktor</Button>
        </div>
      </form>
    </Section>
  );
}
