"use client";

import { useActionState, useState, useTransition } from "react";
import { type ChangePasswordState, changePasswordAction } from "@/app/account-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";

/**
 * Byt eget lösenord. Den personliga koden från admin är bara ett startlösenord.
 * Fälten behålls efter ett fel (12+ tecken är jobbigt att skriva om på mobilen) och töms när bytet lyckats
 * (fälten får en ny nyckel, och därmed nytt tillstånd, när meddelandet "klart" visas).
 */
export function ChangePasswordForm() {
  const [state, action] = useActionState<ChangePasswordState, FormData>(changePasswordAction, {});
  return <Fields key={state.ok ? "klart" : "ny"} state={state} action={action} />;
}

function Fields({ state, action }: { state: ChangePasswordState; action: (formData: FormData) => void }) {
  const [pending, startTransition] = useTransition();
  const [values, setValues] = useState({ current: "", next: "", confirm: "" });
  const set = (k: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [k]: e.target.value }));

  // onSubmit i stället för <form action>: React nollställer annars alla fält efter varje inskickning.
  return (
    <form
      className="flex max-w-md flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
    >
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="success">{state.ok}</Notice> : null}
      <div><Label htmlFor="current">Nuvarande lösenord (eller personlig kod)</Label><Input id="current" name="current" type="password" autoComplete="current-password" required value={values.current} onChange={set("current")} /></div>
      <div>
        <Label htmlFor="next">Nytt lösenord</Label>
        <Input id="next" name="next" type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={values.next} onChange={set("next")} />
        <p className="mt-1 text-xs text-ink-muted">Minst 12 tecken. Använd gärna en mening eller flera ord.</p>
      </div>
      <div><Label htmlFor="confirm">Upprepa nytt lösenord</Label><Input id="confirm" name="confirm" type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={values.confirm} onChange={set("confirm")} /></div>
      <div><Button type="submit" disabled={pending}>{pending ? "Byter…" : "Byt lösenord"}</Button></div>
    </form>
  );
}
