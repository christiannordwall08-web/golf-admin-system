"use client";

import { SendHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef } from "react";
import { type ChatState, sendChatAction } from "@/app/chat-actions";
import { Notice } from "@/components/ui/notice";

/** Frågar var åttonde sekund (när fliken syns) om något ändrats och laddar bara då om sidan. Själva kontrollen är ett litet svar, inte hela sidan. */
export function ChatAutoRefresh({ seconds = 8, channelId }: { seconds?: number; channelId?: string }) {
  const router = useRouter();
  useEffect(() => {
    let last: string | null = null;
    let busy = false;
    const url = `/api/chat/poll${channelId ? `?k=${encodeURIComponent(channelId)}` : ""}`;
    const check = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) return;
        const { sig } = (await res.json()) as { sig: string };
        if (last !== null && sig !== last) router.refresh();
        last = sig;
      } catch {
        // Inget nät just nu: försök igen nästa gång.
      } finally {
        busy = false;
      }
    };
    void check();
    const t = setInterval(check, seconds * 1000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", check);
    };
  }, [router, seconds, channelId]);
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

/** Skrivfältet. Enter skickar, Shift+Enter ger ny rad. Fältet töms när meddelandet gått iväg. */
export function ChatComposer({ channelId, base }: { channelId: string; base: string }) {
  const [state, action, pending] = useActionState<ChatState, FormData>(sendChatAction, {});
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.sentAt) form.current?.reset();
  }, [state.sentAt]);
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
          placeholder="Skriv ett meddelande…"
          className="min-h-11 flex-1 resize-y rounded-xl border border-field bg-white px-3 py-2 text-sm shadow-xs focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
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
