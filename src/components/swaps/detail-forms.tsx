"use client";

import { Loader2 } from "lucide-react";
import { useActionState, useId } from "react";
import { useFormStatus } from "react-dom";
import { Button, type ButtonProps } from "@/components/ui/button";
import { ConfirmSubmitButton } from "@/components/ui/confirm-submit-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import type { WorkCategory } from "@/domain/roles";
import { type SwapFormState, cancelSwapAction, decideSwapFormAction, messageSwapAction, respondSwapAction } from "./actions";

/**
 * Formulären på en passbytesförfrågan. Varje formulär visar serverns felmeddelande (t.ex. "Du har redan ett pass som
 * krockar med det här.") i stället för att sidan tyst laddas om, och knapparna visar laddning och spärras medan servern
 * arbetar, så att ett dubbeltryck inte skickar svaret två gånger.
 */

/** Skickknapp för ett av flera val (name/value). Bara den knapp som trycktes visar laddningstexten; alla spärras. */
function ChoiceButton({ name, value, pendingText, children, ...props }: ButtonProps & { name: string; value: string; pendingText: string }) {
  const { pending, data } = useFormStatus();
  const mine = pending && data?.get(name) === value;
  return (
    <Button type="submit" name={name} value={value} disabled={pending} aria-disabled={pending} {...props}>
      {mine ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
      {mine ? pendingText : children}
    </Button>
  );
}

const ErrorNotice = ({ state }: { state: SwapFormState }) => (state.error ? <Notice tone="danger">{state.error}</Notice> : null);

export function RespondForm({ id, category, exchange }: { id: string; category: WorkCategory; exchange: boolean }) {
  const [state, action] = useActionState<SwapFormState, FormData>(respondSwapAction, {});
  const commentId = useId();
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="category" value={category} />
      <ErrorNotice state={state} />
      <div>
        <Label htmlFor={commentId}>Kommentar (valfri)</Label>
        <Input id={commentId} name="comment" maxLength={500} autoComplete="off" />
      </div>
      <p className="text-xs text-ink-muted">Passen ändras först när Admin har godkänt.</p>
      <div className="grid grid-cols-2 gap-3">
        <ChoiceButton name="decision" value="accept" size="lg" pendingText="Skickar…">{exchange ? "Ja, vi byter" : "Ja, jag tar det"}</ChoiceButton>
        <ChoiceButton name="decision" value="decline" variant="secondary" size="lg" pendingText="Skickar…">Nej</ChoiceButton>
      </div>
    </form>
  );
}

export function DecideForm({ id }: { id: string }) {
  const [state, action] = useActionState<SwapFormState, FormData>(decideSwapFormAction, {});
  const commentId = useId();
  const hintId = useId();
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={id} />
      <ErrorNotice state={state} />
      <div>
        <Label htmlFor={commentId}>Kommentar</Label>
        <Input id={commentId} name="comment" maxLength={500} autoComplete="off" aria-describedby={hintId} />
        <p id={hintId} className="mt-1 text-xs text-ink-muted">Krävs om du nekar. Personerna ser kommentaren.</p>
      </div>
      <div className="flex gap-3">
        <ChoiceButton name="decision" value="approve" pendingText="Godkänner…">Godkänn</ChoiceButton>
        <ChoiceButton name="decision" value="deny" variant="danger" pendingText="Nekar…">Neka</ChoiceButton>
      </div>
    </form>
  );
}

function SendButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="secondary" disabled={pending} aria-disabled={pending}>
      {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
      {pending ? "Skickar…" : "Skicka"}
    </Button>
  );
}

export function MessageForm({ id, back }: { id: string; back: string }) {
  const [state, action] = useActionState<SwapFormState, FormData>(messageSwapAction, {});
  return (
    <form action={action} className="flex flex-col gap-2 border-t border-line p-3">
      <ErrorNotice state={state} />
      <div className="flex gap-2">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="back" value={back} />
        <input name="body" required maxLength={500} placeholder="Skriv ett meddelande" aria-label="Meddelande" className="h-10 flex-1 rounded-lg border border-line bg-white px-3 text-sm" />
        <SendButton />
      </div>
    </form>
  );
}

export function CancelForm({ id, category }: { id: string; category: WorkCategory }) {
  const [state, action] = useActionState<SwapFormState, FormData>(cancelSwapAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <ErrorNotice state={state} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="category" value={category} />
      <div>
        <ConfirmSubmitButton variant="ghost" confirmText="Avbryta förfrågan? Kollegan och Admin får veta det." pendingText="Avbryter…">Avbryt förfrågan</ConfirmSubmitButton>
      </div>
    </form>
  );
}
