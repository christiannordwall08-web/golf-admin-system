"use client";

import { useActionState } from "react";
import { Notice } from "@/components/ui/notice";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SubmitButton } from "@/components/ui/submit-button";
import type { SessionContext, Workplace } from "@/domain/roles";
import { type LoginState, loginAction } from "./actions";

export function LoginForm({ audience, next, workplace }: { audience: SessionContext; next?: string; workplace?: Workplace }) {
  const [state, formAction] = useActionState<LoginState, FormData>(loginAction, {});

  // Steg 2: lösenordet stämde och kontot har tvåfaktor. Lösenordet skickas inte vidare, bara den signerade utmaningen.
  if (state.challenge) {
    return (
      <form action={formAction} className="flex flex-col gap-4" noValidate>
        {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
        <input type="hidden" name="audience" value={audience} />
        <input type="hidden" name="next" value={next ?? ""} />
        <input type="hidden" name="workplace" value={workplace ?? ""} />
        <input type="hidden" name="email" value={state.email ?? ""} />
        <input type="hidden" name="challenge" value={state.challenge} />
        <p className="text-sm text-ink-muted">Lösenordet stämde. Öppna din autentiseringsapp och skriv koden med sex siffror för <b className="text-ink">{state.email}</b>.</p>
        <div>
          <Label htmlFor="code">Kod från appen (eller återställningskod)</Label>
          <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required maxLength={20} placeholder="123 456" />
        </div>
        <SubmitButton size="lg" pendingText="Kontrollerar…" className="mt-1 w-full">Fortsätt</SubmitButton>
        <p className="text-xs text-ink-muted">Tappat telefonen? Skriv en av dina återställningskoder i stället (varje kod går att använda en gång), eller be en annan administratör nollställa din tvåfaktor.</p>
      </form>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      <input type="hidden" name="audience" value={audience} />
      <input type="hidden" name="next" value={next ?? ""} />
      <input type="hidden" name="workplace" value={workplace ?? ""} />
      <div>
        <Label htmlFor="email">E-postadress</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          inputMode="email"
          defaultValue={state.email}
          required
          autoFocus={!state.email}
        />
      </div>
      <div>
        <Label htmlFor="password">Lösenord</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          autoFocus={Boolean(state.email)}
        />
      </div>
      <SubmitButton size="lg" pendingText="Loggar in…" className="mt-1 w-full">
        {audience === "ADMIN" ? "Logga in som Admin" : "Logga in som anställd"}
      </SubmitButton>
    </form>
  );
}
