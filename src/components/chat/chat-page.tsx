import { Pin, PinOff, Trash2, Users } from "lucide-react";
import Link from "next/link";
import { deleteChatMessageAction, pinChatMessageAction, startDirectChatAction } from "@/app/chat-actions";
import { Avatar } from "@/components/ui/avatar";
import { Card } from "@/components/ui/card";
import { ConfirmSubmitButton } from "@/components/ui/confirm-submit-button";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import type { ChatBasePath, ChatViewer } from "@/domain/chat";
import { formatTime, stockholmDateOf } from "@/domain/time";
import { getDb } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { type ChatMessageRow, getChannelView, listChannels, listDirectTargets } from "@/server/services/chat";
import { ChatAutoRefresh, ChatComposer, ScrollToEnd } from "./chat-client";

/** Små textknappar under bubblan. På telefon minst 44 px höga (som buttonVariants), så att de går att träffa. */
const MESSAGE_ACTION = "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-ink-muted max-lg:min-h-11 max-lg:px-3";

function when(d: Date, today: string): string {
  const date = stockholmDateOf(d);
  return date === today ? formatTime(d) : `${date.slice(8)}/${Number(date.slice(5, 7))} ${formatTime(d)}`;
}

function Message({ m, base, canPin, today }: { m: ChatMessageRow; base: ChatBasePath; canPin: boolean; today: string }) {
  return (
    <li className={`flex gap-2.5 ${m.mine ? "flex-row-reverse" : ""}`}>
      <Avatar name={m.authorName} url={m.authorAvatarUrl} size={32} className="mt-5" />
      <div className={`flex max-w-[80%] flex-col ${m.mine ? "items-end" : "items-start"}`}>
        <p className="mb-0.5 text-xs text-ink-muted">{m.mine ? "Du" : m.authorName} · {when(m.createdAt, today)}{m.pinned ? " · fäst" : ""}</p>
        {m.deleted ? (
          <p className="rounded-2xl border border-dashed border-line px-3 py-2 text-sm italic text-ink-muted">Meddelandet är borttaget.</p>
        ) : (
          <p className={`whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm ${m.mine ? "bg-brand-700 text-white" : "bg-white text-ink ring-1 ring-line"} ${m.pinned ? "ring-2 ring-amber-400" : ""}`}>{m.body}</p>
        )}
        {!m.deleted && (m.canDelete || canPin) ? (
          <div className="mt-1 flex gap-1">
            {canPin ? (
              <form action={pinChatMessageAction}>
                <input type="hidden" name="base" value={base} /><input type="hidden" name="messageId" value={m.id} /><input type="hidden" name="pin" value={m.pinned ? "0" : "1"} />
                <button type="submit" className={`${MESSAGE_ACTION} hover:bg-brand-50 hover:text-ink`}>
                  {m.pinned ? <PinOff className="size-3.5" aria-hidden /> : <Pin className="size-3.5" aria-hidden />}{m.pinned ? "Lossa" : "Fäst"}
                </button>
              </form>
            ) : null}
            {m.canDelete ? (
              <form action={deleteChatMessageAction}>
                <input type="hidden" name="base" value={base} /><input type="hidden" name="messageId" value={m.id} />
                {/* Går inte att ångra: fråga först, och visa laddning så att ett dubbeltryck inte skickar två gånger. */}
                <ConfirmSubmitButton variant="ghost" size="sm" confirmText="Ta bort meddelandet? Det går inte att ångra." pendingText="Tar bort…" className={`h-auto ${MESSAGE_ACTION} font-normal hover:bg-red-50 hover:text-red-700`}>
                  <Trash2 className="size-3.5" aria-hidden />Ta bort
                </ConfirmSubmitButton>
              </form>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** Chatten: listan över chattar och den valda chatten. Samma vy i alla paneler. */
export async function ChatPage({ viewer, base, selected }: { viewer: ChatViewer; base: ChatBasePath; selected?: string }) {
  const db = getDb();
  const channels = await listChannels(db, viewer);
  const visibleIds = new Set(channels.map((c) => c.id));
  const current = selected && visibleIds.has(selected) ? selected : channels[0]?.id;
  const view = current ? await getChannelView(db, viewer, current).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e))) : null;
  const targets = await listDirectTargets(db, viewer);
  const today = stockholmDateOf(new Date());

  return (
    <>
      <PageHeader title="Chatt" description={viewer.isAdmin ? "Skriv till all personal, en grupp eller en person. Fäst det som är viktigt." : "Skriv till kollegorna i din grupp, eller direkt till Admin."} />
      <ChatAutoRefresh />
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <Card className="h-fit p-2">
          <nav aria-label="Chattar">
            <ul className="flex flex-col gap-0.5">
              {channels.map((c) => (
                <li key={c.id}>
                  <Link href={`${base}?k=${encodeURIComponent(c.id)}`} aria-current={c.id === current ? "page" : undefined} className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm ${c.id === current ? "bg-brand-50 font-medium text-ink" : "text-ink-muted hover:bg-brand-50/60 hover:text-ink"}`}>
                    {c.kind === "GROUP" ? <span className="inline-flex size-8 items-center justify-center rounded-full bg-brand-100 text-brand-800"><Users className="size-4" aria-hidden /></span> : <Avatar name={c.title} url={c.avatarUrl} size={32} />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{c.title}</span>
                      {c.lastPreview ? <span className="block truncate text-xs font-normal text-ink-muted">{c.lastPreview}</span> : null}
                    </span>
                    {c.unread > 0 ? <span className="rounded-full bg-brand-700 px-2 py-0.5 text-xs font-semibold text-white">{c.unread}<span className="sr-only"> olästa</span></span> : null}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          {targets.length > 0 ? (
            <form action={startDirectChatAction} className="mt-2 flex flex-col gap-1.5 border-t border-line p-2">
              <input type="hidden" name="base" value={base} />
              <label htmlFor="chat-start" className="text-xs font-medium text-ink-muted">{viewer.isAdmin ? "Skriv till en person" : "Skriv till Admin"}</label>
              <div className="flex gap-1.5">
                <select id="chat-start" name="userId" required className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-white px-2 py-1.5 text-sm lg:min-h-9">
                  {targets.map((t) => <option key={t.userId} value={t.userId}>{t.name}{t.isAdmin && viewer.isAdmin ? " (admin)" : ""}</option>)}
                </select>
                <button type="submit" className="min-h-11 rounded-lg border border-line px-3 text-sm font-medium hover:bg-brand-50 lg:min-h-9">Öppna</button>
              </div>
            </form>
          ) : null}
        </Card>

        <Card className="flex min-h-[60vh] flex-col p-0">
          {view ? (
            <>
              <div className="border-b border-line px-4 py-3">
                <h2 className="font-semibold">{view.title}</h2>
                <p className="text-xs text-ink-muted">{view.kind === "DIRECT" ? "Bara ni två ser den här chatten." : view.audience === "ADMINS" ? "Bara administratörer." : view.audience === "ALL" ? "All personal och Admin." : `Alla i ${view.title.toLowerCase()} och Admin.`}</p>
              </div>
              {view.pinned.length > 0 ? (
                <section aria-label="Fästa meddelanden" className="border-b border-line bg-amber-50/60 px-4 py-2.5">
                  <ul className="flex flex-col gap-1.5">
                    {view.pinned.map((p) => (
                      <li key={p.id} className="flex gap-2 text-sm"><Pin className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden /><span><span className="font-medium">{p.authorName}:</span> <span className="whitespace-pre-wrap">{p.body}</span></span></li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <div className="flex-1 overflow-y-auto px-4 py-4" style={{ maxHeight: "60vh" }}>
                {view.messages.length === 0 ? (
                  <p className="py-10 text-center text-sm text-ink-muted">Inga meddelanden än. Skriv det första.</p>
                ) : (
                  <ol className="flex flex-col gap-3" aria-label="Meddelanden">
                    {view.messages.map((m) => <Message key={m.id} m={m} base={base} canPin={view.canPin} today={today} />)}
                  </ol>
                )}
                <ScrollToEnd marker={`${view.id}:${view.messages.at(-1)?.id ?? ""}`} />
              </div>
              <div className="border-t border-line p-3">
                {view.readOnly ? <Notice tone="info">{view.readOnly}</Notice> : <ChatComposer key={view.id} channelId={view.id} base={base} />}
              </div>
            </>
          ) : (
            <EmptyState title="Ingen chatt vald">Välj en chatt i listan.</EmptyState>
          )}
        </Card>
      </div>
    </>
  );
}
