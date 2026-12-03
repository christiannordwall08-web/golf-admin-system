"use client";

import { useActionState } from "react";
import { type PreviewScanLoginState, previewScanLoginAction } from "@/app/dev/actions";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";

/** UTVECKLING: testinloggning för bollplockare efter scanning. Visas bara i lokalt förhandsvisningsläge. PIN-koden kontrolleras inte. */
export function PreviewScanLoginForm({ next }: { next?: string }) {
  const [state, formAction] = useActionState<PreviewScanLoginState, FormData>(previewScanLoginAction, {});
  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <Notice tone="warning">Testläge: skriv vad som helst. PIN-koden kontrolleras inte.</Notice>
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      <input type="hidden" name="next" value={next ?? ""} />
      <div>
        <Label htmlFor="firstName">Förnamn</Label>
        <Input id="firstName" name="firstName" autoComplete="given-name" defaultValue={state.firstName} required autoFocus />
      </div>
      <div>
        <Label htmlFor="lastName">Efternamn</Label>
        <Input id="lastName" name="lastName" autoComplete="family-name" defaultValue={state.lastName} required />
      </div>
      <div>
        <Label htmlFor="pin">PIN-kod</Label>
        <Input id="pin" name="pin" type="password" inputMode="numeric" autoComplete="off" />
      </div>
      <SubmitButton size="lg" pendingText="Loggar in…" className="mt-1 w-full">Logga in som bollplockare</SubmitButton>
    </form>
  );
}
