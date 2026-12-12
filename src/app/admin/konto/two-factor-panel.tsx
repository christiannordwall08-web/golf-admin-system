"use client";

import { useActionState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import {
  type TwoFactorState,
  cancelTwoFactorAction,
  confirmTwoFactorAction,
  disableTwoFactorAction,
  regenerateCodesAction,
  startTwoFactorAction,
} from "./two-factor-actions";

type Setup = { secretGrouped: string; uri: string };
type Props = { enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number; pending: Setup | null; accountEmail: string };

function RecoveryCodes({ codes }: { codes: string[] }) {
  return (
    <Notice tone="success" title="Spara dina återställningskoder nu">
      <p className="mt-1 text-sm">De visas bara den här gången. Förvara dem säkert (till exempel i en lösenordshanterare eller utskrivna). Varje kod går att använda en gång om du tappar telefonen.</p>
      <ul className="mt-3 grid grid-cols-2 gap-2 font-mono text-base tracking-wider select-all sm:grid-cols-5">
        {codes.map((c) => <li key={c} className="rounded bg-white px-2 py-1 text-center">{c}</li>)}
      </ul>
    </Notice>
  );
}

export function TwoFactorPanel({ enabled, enabledAt, recoveryCodesLeft, pending, accountEmail }: Props) {
  const [start, startAction] = useActionState<TwoFactorState, FormData>(startTwoFactorAction, {});
  const [confirm, confirmAction] = useActionState<TwoFactorState, FormData>(confirmTwoFactorAction, {});
  const [disable, disableAction] = useActionState<TwoFactorState, FormData>(disableTwoFactorAction, {});
  const [regen, regenAction] = useActionState<TwoFactorState, FormData>(regenerateCodesAction, {});
  const [cancelling, startCancel] = useTransition();

  const codes = confirm.recoveryCodes ?? regen.recoveryCodes;

  if (codes) {
    return (
      <div className="flex flex-col gap-4">
        <RecoveryCodes codes={codes} />
        <div><Button type="button" onClick={() => location.reload()}>Jag har sparat koderna</Button></div>
      </div>
    );
  }

  if (!enabled) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-ink-muted">
          Tvåfaktor betyder att du, förutom lösenordet, skriver en kod med sex siffror från en app i telefonen när du loggar in som Admin. Det skyddar alla löner och personuppgifter även om ditt lösenord skulle komma bort.
          Det fungerar med Google Authenticator, Microsoft Authenticator, 1Password, Aegis och liknande.
        </p>
        {start.error ? <Notice tone="danger">{start.error}</Notice> : null}
        {!pending ? (
          <form action={startAction} className="flex flex-wrap items-end gap-3">
            <div><Label htmlFor="tf-pw">Ditt lösenord</Label><Input id="tf-pw" name="password" type="password" autoComplete="current-password" required /></div>
            <SubmitButton pendingText="Förbereder…">Slå på tvåfaktor</SubmitButton>
          </form>
        ) : (
          <div className="flex flex-col gap-4 rounded-lg border border-line p-4">
            <ol className="list-decimal space-y-2 pl-5 text-sm">
              <li>Öppna din autentiseringsapp och välj att lägga till ett konto med <b>nyckel</b> (manuell inmatning).</li>
              <li>Skriv kontonamn <b>{accountEmail}</b> och den här nyckeln: <code className="rounded bg-stone-100 px-2 py-1 text-base font-semibold tracking-wider select-all">{pending.secretGrouped}</code></li>
              <li>Skriv in koden som appen nu visar och bekräfta.</li>
            </ol>
            <p className="text-xs text-ink-muted">Har du en app som kan öppna länkar: <a className="underline" href={pending.uri}>lägg till direkt i appen</a>. Nyckeln är hemlig. Visa den inte för någon.</p>
            {confirm.error ? <Notice tone="danger">{confirm.error}</Notice> : null}
            <form action={confirmAction} className="flex max-w-xs flex-col gap-3">
              <div><Label htmlFor="tf-code">Kod från appen</Label><Input id="tf-code" name="code" inputMode="numeric" autoComplete="one-time-code" required maxLength={8} placeholder="123 456" /></div>
              <div className="flex gap-2">
                <SubmitButton pendingText="Kontrollerar…">Bekräfta och slå på</SubmitButton>
                <Button type="button" variant="ghost" disabled={cancelling} onClick={() => startCancel(async () => { await cancelTwoFactorAction(); location.reload(); })}>Avbryt</Button>
              </div>
            </form>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <Notice tone="success" title="Tvåfaktor är påslagen">
        {enabledAt ? <p className="mt-1 text-sm">Aktiverad {enabledAt}. Du har {recoveryCodesLeft} oanvända återställningskoder.</p> : null}
        {recoveryCodesLeft <= 2 ? <p className="mt-1 text-sm font-medium">Du har få återställningskoder kvar. Skapa nya nedan.</p> : null}
      </Notice>
      {disable.ok ? <Notice tone="success">{disable.ok}</Notice> : null}

      <section>
        <h3 className="text-sm font-semibold">Nya återställningskoder</h3>
        <p className="mb-3 mt-0.5 text-xs text-ink-muted">De gamla koderna slutar gälla. Kräver ditt lösenord och en kod från appen.</p>
        {regen.error ? <Notice tone="danger" className="mb-3">{regen.error}</Notice> : null}
        <form action={regenAction} className="flex flex-wrap items-end gap-3">
          <div><Label htmlFor="rg-pw">Lösenord</Label><Input id="rg-pw" name="password" type="password" autoComplete="current-password" required /></div>
          <div><Label htmlFor="rg-code">Kod från appen</Label><Input id="rg-code" name="code" inputMode="numeric" autoComplete="one-time-code" required maxLength={8} /></div>
          <SubmitButton variant="secondary" pendingText="Skapar…">Skapa nya koder</SubmitButton>
        </form>
      </section>

      <section className="border-t border-line pt-5">
        <h3 className="text-sm font-semibold">Stäng av tvåfaktor</h3>
        <p className="mb-3 mt-0.5 text-xs text-ink-muted">Kräver ditt lösenord och en kod från appen (eller en återställningskod). Behöver du byta telefon: stäng av och slå på igen.</p>
        {disable.error ? <Notice tone="danger" className="mb-3">{disable.error}</Notice> : null}
        <form action={disableAction} className="flex flex-wrap items-end gap-3">
          <div><Label htmlFor="ds-pw">Lösenord</Label><Input id="ds-pw" name="password" type="password" autoComplete="current-password" required /></div>
          <div><Label htmlFor="ds-code">Kod</Label><Input id="ds-code" name="code" autoComplete="one-time-code" required maxLength={20} /></div>
          <SubmitButton variant="danger" pendingText="Stänger av…">Stäng av</SubmitButton>
        </form>
      </section>
    </div>
  );
}
