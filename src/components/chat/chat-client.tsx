"use client";

import { SendHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { type ChatState, sendChatAction } from "@/app/chat-actions";
import { Notice } from "@/components/ui/notice";

/** Hämtar nya meddelanden var åttonde sekund när fliken syns (ingen öppen anslutning behövs). */
export function ChatAutoRefresh({ seconds = 8 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

/** Rullar ned till senaste meddelandet när chatten öppnas och när nya kommer. */
export function ScrollToEnd({ marker }: { marker: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "end" });
  }, [marker]);
  return <div ref={ref} />;
}

/**
 * Skrivfältet. Enter skickar, Shift+Enter ger ny rad. Fältet töms först när meddelandet gått iväg: vid fel (för många
 * meddelanden, utgången inloggning, stängd chatt) står texten kvar. Därför är fältet kontrollerat; React nollställer annars
 * okontrollerade fält efter varje formuläråtgärd, även när den svarar med ett fel.
 */
export function ChatComposer({ channelId, base }: { channelId: string; base: string }) {
  const [body, setBody] = useState("");
  const [state, action, pending] = useActionState<ChatState, FormData>(async (prev, formData) => {
    const result = await sendChatAction(prev, formData);
    if (result.sentAt) setBody("");
    return result;
  }, {});
  const form = useRef<HTMLFormElement>(null);
  return (
    <form ref={form} action={action} className="flex flex-col gap-2">
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      <input type="hidden" name="channelId" value={channelId} />
      <input type="hidden" name="base" value={base} />
      <div className="flex items-end gap-2">
        <label htmlFor="chat-body" className="sr-only">Meddelande</label>
        <textarea
          id="chat-body"
          name="body"
          rows={2}
          maxLength={2000}
          required
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Skriv ett meddelande…"
          className="min-h-11 flex-1 resize-y rounded-xl border border-line bg-white px-3 py-2 text-sm shadow-xs focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              form.current?.requestSubmit();
            }
          }}
        />
        <button type="submit" disabled={pending} aria-label="Skicka" className="inline-flex size-11 items-center justify-center rounded-xl bg-brand-700 text-white hover:bg-brand-800 disabled:opacity-60">
          <SendHorizontal className="size-5" aria-hidden />
        </button>
      </div>
    </form>
  );
}
