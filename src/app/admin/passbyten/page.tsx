import { ArrowLeftRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { decideSwapAction } from "@/components/swaps/actions";
import { SWAP_DECISION_ERRORS } from "@/components/swaps/errors";
import { SwapStatusBadge } from "@/components/swaps/swap-pages";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { SectionTabs, adminRequestTabs } from "@/components/layout/section-tabs";
import { PageHeader } from "@/components/ui/page-header";
import { SubmitButton } from "@/components/ui/submit-button";
import { flashErrorText } from "@/domain/flash";
import { CATEGORY_LABEL } from "@/domain/roles";
import { localToInstant, formatDateLong } from "@/domain/time";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { getAdminRequestCounts } from "@/server/queries/dashboard";
import { type SwapRow, listSwapsForAdmin } from "@/server/services/swaps";

export const metadata: Metadata = { title: "Passbyten" };
// Samma namn som personalen ser (swap-pages.tsx).
const KIND = { DIRECT: "Be kollega ta passet", OPEN: "Öppen förfrågan", EXCHANGE: "Byta pass med kollega", CHANGE: "Ändringsbegäran" } as const;

function SwapList({ items, quick = false }: { items: SwapRow[]; quick?: boolean }) {
  return (
    <ul className="divide-y divide-line">
      {items.map((r) => (
        <li key={r.id}>
          <Link href={`/admin/passbyten/${r.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm hover:bg-brand-50/50">
            <span className="min-w-32 font-medium first-letter:uppercase">{formatDateLong(localToInstant(r.shiftDate, "12:00"))} <span className="font-normal text-ink-muted">· {r.shiftTime}</span></span>
            <span className="text-ink-muted">{CATEGORY_LABEL[r.category]} · {r.requester}{r.colleague ? ` → ${r.colleague}` : ""} · {KIND[r.kind]}{r.counterDate ? ` · mot ${formatDateLong(localToInstant(r.counterDate, "12:00"))}` : ""}</span>
            {quick ? null : <span className="ml-auto"><SwapStatusBadge status={r.status} /></span>}
          </Link>
          {quick ? (
            <div className="flex items-center gap-2 px-4 pb-3 text-sm">
              <form action={decideSwapAction}>
                <input type="hidden" name="id" value={r.id} />
                <input type="hidden" name="back" value="list" />
                <SubmitButton name="decision" value="approve" pendingText="Godkänner…">Godkänn</SubmitButton>
              </form>
              <Link href={`/admin/passbyten/${r.id}`} className="text-brand-700 hover:underline">Öppna för att neka eller skriva</Link>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export default async function AdminSwapsPage({ searchParams }: { searchParams: Promise<{ klart?: string; fel?: string }> }) {
  const sp = await searchParams;
  const session = await requireAdminArea();
  const [rows, counts] = await Promise.all([listSwapsForAdmin(getDb(), toActor(session)), getAdminRequestCounts(getDb(), toActor(session))]);
  const waiting = rows.filter((r) => r.status === "AWAITING_ADMIN");
  const rest = rows.filter((r) => r.status !== "AWAITING_ADMIN");
  const error = flashErrorText(sp.fel, SWAP_DECISION_ERRORS);
  return (
    <>
      <SectionTabs tabs={adminRequestTabs(counts)} active="/admin/passbyten" />
      <PageHeader title="Passbyten" description="Förfrågningar från Golfshop och Bollplockare. Inget ändras i schemat förrän du godkänner." />
      {sp.klart && !error ? <Notice tone="success" className="mb-4">Godkänt. Personalen har fått besked.</Notice> : null}
      {error ? <Notice tone="danger" className="mb-4">{error}</Notice> : null}
      <Card className="mb-6 border-brand-200"><CardContent className="p-0">
        <h2 className="border-b border-line px-4 py-2 text-sm font-semibold">Att besluta ({waiting.length})</h2>
        {waiting.length ? <SwapList items={waiting} quick /> : <EmptyState icon={ArrowLeftRight} title="Inget väntar på beslut" />}
      </CardContent></Card>
      <Card><CardContent className="p-0">
        <h2 className="border-b border-line px-4 py-2 text-sm font-semibold">Övriga</h2>
        {rest.length ? <SwapList items={rest} /> : <EmptyState title="Inga andra förfrågningar" />}
      </CardContent></Card>
    </>
  );
}
