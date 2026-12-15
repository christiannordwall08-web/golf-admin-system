import { ArrowLeftRight } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmSubmitButton } from "@/components/ui/confirm-submit-button";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { genitive } from "@/domain/names";
import type { WorkCategory } from "@/domain/roles";
import { dbDateToString, formatDateLong, formatDateShort, formatTime, localToInstant } from "@/domain/time";
import { getDb } from "@/server/db";
import type { Actor } from "@/server/services/pay-rates";
import { type SwapRow, getSwapDetail, listColleagueShifts, listColleagues, listMySwaps, shiftTimeLabel } from "@/server/services/swaps";
import { cancelSwapAction, decideSwapAction, messageSwapAction, respondSwapAction } from "./actions";
import { NewSwapForm } from "./new-swap-form";

const STATUS: Record<SwapRow["status"], { tone: "warning" | "info" | "success" | "danger" | "neutral"; text: string }> = {
  AWAITING_COLLEAGUE: { tone: "warning", text: "Väntar på kollegan" },
  AWAITING_ADMIN: { tone: "info", text: "Väntar på godkännande" },
  DECLINED_BY_COLLEAGUE: { tone: "danger", text: "Kollegan sa nej" },
  APPROVED: { tone: "success", text: "Godkänt" },
  DENIED: { tone: "danger", text: "Admin sa nej" },
  CANCELLED: { tone: "neutral", text: "Avbrutet" },
};
const KIND: Record<SwapRow["kind"], string> = { DIRECT: "Be kollega ta passet", OPEN: "Öppen förfrågan", EXCHANGE: "Byta pass med kollega", CHANGE: "Ändringsbegäran" };
const day = (d: string) => formatDateLong(localToInstant(d, "12:00"));

export function SwapStatusBadge({ status, kind }: { status: SwapRow["status"]; kind?: SwapRow["kind"] }) {
  // En ändringsbegäran ändrar inget av sig själv: "Godkänt" vore missvisande.
  if (kind === "CHANGE" && status === "APPROVED") return <Badge tone="info">Läst av Admin</Badge>;
  return <Badge tone={STATUS[status].tone}>{STATUS[status].text}</Badge>;
}

/** Vad som händer nu, i en mening. */
function statusExplanation(r: SwapRow, canRespond: boolean): string {
  switch (r.status) {
    case "AWAITING_COLLEAGUE":
      return canRespond ? "Förfrågan väntar på ditt svar nedan. Inget ändras i schemat förrän Admin har godkänt." : `Väntar på svar från ${r.colleague ?? "någon av kollegorna"}. Passen ändras inte förrän Admin har godkänt.`;
    case "AWAITING_ADMIN":
      return r.kind === "CHANGE" ? "Väntar på att Admin avgör." : `${r.colleague ?? "En kollega"} har tackat ja. Nu väntar det på att Admin godkänner. Passen ändras först då.`;
    case "APPROVED":
      return r.kind === "CHANGE" ? "Admin har läst din begäran. Passet är kvar som det är tills Admin ändrar det." : "Godkänt av admin. Schemat är uppdaterat.";
    case "DECLINED_BY_COLLEAGUE":
      return `${r.colleague ?? "Kollegan"} kunde inte. Passet är kvar hos ${r.requester}.`;
    case "DENIED":
      return `Admin nekade${r.adminComment ? `: ${r.adminComment}` : ""}. Passen är oförändrade.`;
    default:
      return "Förfrågan är avbruten. Inget ändrades i schemat.";
  }
}

/** Min lista över passbyten: sådana som väntar på mig först. */
export async function SwapListPage({ actor, category, base }: { actor: Actor; category: WorkCategory; base: string }) {
  const rows = await listMySwaps(getDb(), actor, category);
  const waiting = rows.filter((r) => r.needsMyAnswer);
  const mine = rows.filter((r) => r.mine);
  // Förfrågningar från kollegor som jag redan har svarat på (annars hittar man dem bara via notisen).
  const answered = rows.filter((r) => !r.mine && !r.needsMyAnswer);
  const Row = ({ r }: { r: SwapRow }) => (
    <li>
      <Link href={`${base}/${r.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm hover:bg-brand-50/50">
        <span className="min-w-32 font-medium first-letter:uppercase">{day(r.shiftDate)} <span className="font-normal text-ink-muted">· {r.shiftTime}</span></span>
        <span className="text-ink-muted">
          {r.mine ? `${KIND[r.kind]}${r.colleague ? (r.kind === "OPEN" ? ` · ${r.colleague} tog passet` : ` · ${r.colleague}`) : ""}` : `${r.requester} · ${KIND[r.kind]}`}
          {r.counterDate ? ` · mot ${day(r.counterDate)}` : ""}
        </span>
        <span className="ml-auto"><SwapStatusBadge status={r.status} kind={r.kind} /></span>
      </Link>
    </li>
  );
  return (
    <>
      <PageHeader title="Passbyten" description="Be en kollega ta ditt pass, eller byt pass med en kollega. Kollegan svarar och Admin godkänner." actions={<Link href={`${base}/ny`} className={buttonVariants({ variant: "primary" })}>Nytt passbyte</Link>} />
      {waiting.length > 0 ? (
        <Card className="mb-6 border-warning-200">
          <CardContent className="p-0">
            <h2 className="border-b border-line px-4 py-2 text-sm font-semibold text-warning-700">Väntar på ditt svar</h2>
            <ul className="divide-y divide-line">{waiting.map((r) => <Row key={r.id} r={r} />)}</ul>
          </CardContent>
        </Card>
      ) : null}
      {answered.length > 0 ? (
        <Card className="mb-6">
          <CardContent className="p-0">
            <h2 className="border-b border-line px-4 py-2 text-sm font-semibold">Förfrågningar från kollegor</h2>
            <ul className="divide-y divide-line">{answered.map((r) => <Row key={r.id} r={r} />)}</ul>
          </CardContent>
        </Card>
      ) : null}
      <Card>
        <CardContent className="p-0">
          <h2 className="border-b border-line px-4 py-2 text-sm font-semibold">Mina förfrågningar</h2>
          {mine.length === 0 ? <EmptyState icon={ArrowLeftRight} title="Inga passbyten ännu">Du kan be en kollega ta ett pass, byta pass med en kollega eller be Admin om en ändring.</EmptyState> : <ul className="divide-y divide-line">{mine.map((r) => <Row key={r.id} r={r} />)}</ul>}
        </CardContent>
      </Card>
    </>
  );
}

export async function NewSwapPage({ actor, category, shiftId }: { actor: Actor; category: WorkCategory; shiftId?: string }) {
  const db = getDb();
  const now = new Date();
  const mine = await db.shift.findMany({
    where: { assignedEmployee: { userId: actor.id, category }, category, publicationStatus: "PUBLISHED", workStatus: { not: "CANCELLED" }, OR: [{ openEnded: false, endsAt: { gt: now } }, { openEnded: true, startsAt: { gt: now } }], workTimeEntry: null, swapRequests: { none: { status: { in: ["AWAITING_COLLEAGUE", "AWAITING_ADMIN"] } } } },
    orderBy: { startsAt: "asc" },
    take: 40,
  });
  const [colleagues, colleagueShifts] = await Promise.all([listColleagues(db, actor, category), listColleagueShifts(db, actor, category, now)]);
  return (
    <div className="mx-auto w-full max-w-xl">
      <PageHeader title="Nytt passbyte" description="Be en kollega ta ditt pass, eller byta pass med dig." />
      {mine.length === 0 ? (
        <Card><EmptyState icon={ArrowLeftRight} title="Du har inga pass som kan bytas">Bara kommande, publicerade pass som du inte börjat arbeta på kan bytas.</EmptyState></Card>
      ) : (
        <NewSwapForm
          category={category}
          shiftId={shiftId}
          shifts={mine.map((s) => ({ id: s.id, label: `${day(dbDateToString(s.localDate))}, ${shiftTimeLabel(s)}` }))}
          colleagues={colleagues.map((c) => ({ id: c.id, label: c.name }))}
          colleagueShifts={colleagueShifts.map((c) => ({ id: c.id, employeeId: c.employeeId, label: `${day(c.date)}, ${c.time}` }))}
        />
      )}
    </div>
  );
}

/** Detaljsida med tråd och åtgärder. `admin` = Admins vy (beslut), annars personalens. */
export async function SwapDetailPage({ actor, id, category, backHref, admin = false, notice }: { actor: Actor; id: string; category?: WorkCategory; backHref: string; admin?: boolean; notice?: { tone: "success" | "danger"; text: string } }) {
  const d = await getSwapDetail(getDb(), actor, id).catch(() => null);
  if (!d) notFound();
  const r = d.row;
  const cat = category ?? r.category;
  return (
    <div className="mx-auto w-full max-w-2xl">
      <Link href={backHref} className="text-sm text-brand-700 hover:underline">← Alla passbyten</Link>
      <PageHeader title={admin ? `${r.requester} ${r.kind === "EXCHANGE" ? "vill byta pass" : r.kind === "CHANGE" ? "vill ändra ett pass" : "vill lämna ett pass"}` : KIND[r.kind]} description={`${r.requester} · ${day(r.shiftDate)}${r.counterDate ? ` ↔ ${day(r.counterDate)}` : ""}`} actions={<SwapStatusBadge status={r.status} kind={r.kind} />} />
      {notice ? <Notice tone={notice.tone} className="mb-4">{notice.text}</Notice> : null}
      <Notice tone={r.status === "APPROVED" ? "success" : r.status === "DENIED" || r.status === "DECLINED_BY_COLLEAGUE" ? "danger" : "info"} className="mb-4">{statusExplanation(r, d.canRespond)}</Notice>
      <Card className="mb-4">
        <CardContent className="flex flex-col gap-3 p-5 text-sm">
          {r.kind === "CHANGE" ? (
            <p><span className="text-ink-muted">Begäran gäller:</span> <b className="first-letter:uppercase">{day(r.shiftDate)}, {r.shiftTime}</b></p>
          ) : (
            <ul className="flex flex-col gap-2">
              <li>
                <b>{r.requester}</b> <span className="text-ink-muted">lämnar</span> <b className="first-letter:uppercase">{day(r.shiftDate)}, {r.shiftTime}</b>
                <span className="text-ink-muted"> → </span>
                <b>{r.colleague ?? (r.kind === "OPEN" ? "ingen har tackat ja än" : "–")}</b> <span className="text-ink-muted">tar passet</span>
              </li>
              {r.counterDate && r.counterTime ? (
                <li>
                  <b>{r.colleague ?? "Kollegan"}</b> <span className="text-ink-muted">lämnar</span> <b className="first-letter:uppercase">{day(r.counterDate)}, {r.counterTime}</b>
                  <span className="text-ink-muted"> → </span>
                  <b>{r.requester}</b> <span className="text-ink-muted">tar passet</span>
                </li>
              ) : null}
            </ul>
          )}
          {r.adminComment ? <p><span className="text-ink-muted">Admins kommentar:</span> {r.adminComment}</p> : null}
        </CardContent>
      </Card>

      {d.canRespond ? (
        <Card className="mb-4 border-warning-200"><CardContent className="p-4">
          <p className="mb-3 text-sm font-semibold">
            {r.kind === "EXCHANGE" && r.counterDate
              ? `${r.requester} vill byta: du tar ${day(r.shiftDate)} (${r.shiftTime}) och ${r.requester} tar ditt pass ${day(r.counterDate)} (${r.counterTime}). Går det bra?`
              : `Kan du ta ${genitive(r.requester)} pass ${day(r.shiftDate)} (${r.shiftTime})?`}
          </p>
          <form action={respondSwapAction} className="flex flex-col gap-3">
            <input type="hidden" name="id" value={id} /><input type="hidden" name="category" value={cat} />
            <input name="comment" maxLength={500} placeholder="Valfri kommentar" className="h-10 rounded-lg border border-field bg-white px-3 text-sm" />
            <p className="text-xs text-ink-muted">Passen ändras först när Admin har godkänt.</p>
            <div className="grid grid-cols-2 gap-3">
              <Button type="submit" name="decision" value="accept" size="lg">{r.kind === "EXCHANGE" ? "Ja, vi byter" : "Ja, jag tar det"}</Button>
              <Button type="submit" name="decision" value="decline" variant="secondary" size="lg">Nej</Button>
            </div>
          </form>
        </CardContent></Card>
      ) : null}

      {admin && r.kind === "CHANGE" && ["AWAITING_ADMIN", "APPROVED"].includes(r.status) ? (
        <Card className="mb-4 border-brand-200"><CardContent className="flex flex-col gap-3 p-4 text-sm">
          <p className="font-semibold">Så här ändrar du passet</p>
          <p className="text-ink-muted">Att godkänna ändrar inte schemat. Öppna passet och ändra det själv. {r.requester} får en notis när du har ändrat.</p>
          <div><Link href={`/admin/schema/pass/${d.shiftId}`} className={buttonVariants({ variant: "primary" })}>Öppna passet och ändra</Link></div>
        </CardContent></Card>
      ) : null}

      {d.canDecide ? (
        <Card className="mb-4 border-brand-200"><CardContent className="p-4">
          <p className="mb-3 text-sm font-semibold">Beslut</p>
          <form action={decideSwapAction} className="flex flex-col gap-3">
            <input type="hidden" name="id" value={id} />
            <input name="comment" maxLength={500} placeholder="Kommentar (krävs om du nekar)" className="h-10 rounded-lg border border-field bg-white px-3 text-sm" />
            <div className="flex gap-3">
              <Button type="submit" name="decision" value="approve">{r.kind === "CHANGE" ? "Godkänn och ändra passet" : "Godkänn"}</Button>
              <Button type="submit" name="decision" value="deny" variant="danger">Neka</Button>
            </div>
          </form>
        </CardContent></Card>
      ) : null}

      {d.messages.length > 0 || ["AWAITING_COLLEAGUE", "AWAITING_ADMIN"].includes(r.status) ? (
      <Card className="mb-4"><CardContent className="p-0">
        <h2 className="border-b border-line px-4 py-2 text-sm font-semibold">Meddelanden</h2>
        {d.messages.length === 0 ? <p className="px-4 py-3 text-sm text-ink-muted">Inga meddelanden än.</p> : null}
        <ul className="divide-y divide-line">
          {d.messages.map((m) => (
            <li key={m.id} className="px-4 py-2.5 text-sm">
              <p className="text-xs text-ink-muted">{m.author}{m.isAdmin ? " (admin)" : ""} · {formatDateShort(m.at)} {formatTime(m.at)}</p>
              <p>{m.body}</p>
            </li>
          ))}
        </ul>
        {["AWAITING_COLLEAGUE", "AWAITING_ADMIN"].includes(r.status) ? (
          <form action={messageSwapAction} className="flex gap-2 border-t border-line p-3">
            <input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={admin ? `/admin/passbyten/${id}` : `${backHref}/${id}`} />
            <input name="body" required maxLength={500} placeholder="Skriv ett meddelande" aria-label="Meddelande" className="h-10 flex-1 rounded-lg border border-field bg-white px-3 text-sm" />
            <Button type="submit" variant="secondary">Skicka</Button>
          </form>
        ) : null}
      </CardContent></Card>
      ) : null}

      {d.canCancel ? (
        <form action={cancelSwapAction}>
          <input type="hidden" name="id" value={id} /><input type="hidden" name="category" value={cat} />
          <ConfirmSubmitButton variant="ghost" confirmText="Avbryta förfrågan? Kollegan och Admin får veta det." pendingText="Avbryter…">Avbryt förfrågan</ConfirmSubmitButton>
        </form>
      ) : null}
    </div>
  );
}
