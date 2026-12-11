import { Bell } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatDateShort, formatTime } from "@/domain/time";
import { cn } from "@/lib/utils";
import { getDb } from "@/server/db";
import { countMyUnread, listMyNotifications } from "@/server/services/notifications";
import Link from "next/link";
import { markAllReadAction } from "./actions";

/** Mina notiser. `userId` kommer från den inloggade sessionen (anroparen har redan kontrollerat inloggningen). */
export async function NotificationsPage({ userId, basePath, important = false }: { userId: string; basePath?: string; important?: boolean }) {
  const items = await listMyNotifications(getDb(), userId, 50, { hideRoutine: important });
  const unread = await countMyUnread(getDb(), userId); // alla olästa, inte bara de som ryms på sidan
  const chip = (active: boolean) => (active ? "inline-flex items-center max-lg:min-h-11 rounded-full bg-brand-700 px-3.5 py-1.5 text-sm font-medium text-white" : "inline-flex items-center max-lg:min-h-11 rounded-full border border-line bg-white px-3.5 py-1.5 text-sm font-medium text-ink-muted hover:bg-brand-50");
  return (
    <>
      {basePath ? (
        <div className="mb-3 flex gap-2" role="navigation" aria-label="Filter">
          <Link href={basePath} className={chip(!important)} aria-current={!important ? "page" : undefined}>Alla</Link>
          <Link href={`${basePath}?visa=viktiga`} className={chip(important)} aria-current={important ? "page" : undefined}>Utan in- och utklockningar</Link>
        </div>
      ) : null}
      <PageHeader
        title="Notiser"
        description={unread > 0 ? `${unread} olästa${important ? " (alla slag)" : ""}` : "Du har läst allt"}
        actions={
          unread > 0 ? (
            <form action={markAllReadAction}>
              <SubmitButton variant="secondary" pendingText="Markerar…">Markera alla som lästa</SubmitButton>
            </form>
          ) : null
        }
      />
      {items.length === 0 ? (
        <Card><EmptyState icon={Bell} title="Inga notiser ännu">Här visas passbyten, dagsavslut och annat som kräver din uppmärksamhet.</EmptyState></Card>
      ) : (
        <Card className="overflow-hidden p-0">
          <ul className="divide-y divide-line">
            {items.map((n) => {
              const inner = (
                <>
                  <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-brand-600")} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className={cn("block text-sm", !n.readAt && "font-semibold")}>{n.title}</span>
                    {n.body ? <span className="block text-sm text-ink-muted">{n.body}</span> : null}
                  </span>
                  <time dateTime={n.createdAt.toISOString()} className="shrink-0 text-xs whitespace-nowrap text-ink-muted tabular-nums">
                    {formatDateShort(n.createdAt)} {formatTime(n.createdAt)}
                  </time>
                </>
              );
              // Vanlig länk: GET markerar som läst och omdirigerar, så den ska inte förhämtas.
              return (
                <li key={n.id}>
                  <a href={`/notiser/${n.id}`} className="flex items-start gap-3 px-4 py-3 hover:bg-brand-50/50">{inner}</a>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </>
  );
}
