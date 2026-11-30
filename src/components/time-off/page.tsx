import { CalendarOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { CATEGORY_LABEL, type WorkCategory } from "@/domain/roles";
import { formatDateShort, localToInstant, stockholmDateOf } from "@/domain/time";
import { requireEmployeeArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { TIME_OFF_KIND_LABEL, TIME_OFF_STATUS_LABEL, type TimeOffRow, listMyTimeOff } from "@/server/services/time-off";
import { cancelTimeOffAction } from "./actions";
import { TimeOffRequestForm } from "./request-form";

const TONE = { PENDING: "warning", APPROVED: "success", DENIED: "danger", CANCELLED: "neutral" } as const;

export const period = (r: Pick<TimeOffRow, "startDate" | "endDate">) => {
  const f = (d: string) => formatDateShort(localToInstant(d, "12:00"));
  return r.startDate === r.endDate ? f(r.startDate) : `${f(r.startDate)} – ${f(r.endDate)}`;
};

function Row({ r, canCancel }: { r: TimeOffRow; canCancel: boolean }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm">
      <span className="min-w-40 font-medium tabular-nums">{period(r)}</span>
      <span>{TIME_OFF_KIND_LABEL[r.kind]}</span>
      <Badge tone={TONE[r.status]}>{TIME_OFF_STATUS_LABEL[r.status]}</Badge>
      {r.note ? <span className="text-ink-muted italic">{r.note}</span> : null}
      {r.decisionComment ? <span className="text-xs text-ink-muted">Svar{r.decidedBy ? ` från ${r.decidedBy}` : ""}: {r.decisionComment}</span> : null}
      {canCancel && (r.status === "PENDING" || r.status === "APPROVED") ? (
        <form action={cancelTimeOffAction} className="ml-auto">
          <input type="hidden" name="id" value={r.id} />
          <Button type="submit" variant="ghost" size="sm">Avbryt</Button>
        </form>
      ) : null}
    </li>
  );
}

/** Ledighet: ansök, se svar och dina tidigare ansökningar. */
export async function TimeOffPage({ category }: { category: WorkCategory }) {
  const { session } = await requireEmployeeArea(category);
  const now = new Date();
  const { upcoming, past } = await listMyTimeOff(getDb(), toActor(session), category, now);
  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader title="Ledighet" description={`${CATEGORY_LABEL[category]} · ansök om ledighet eller tala om när du inte kan jobba`} />
      <Card className="mb-6">
        <CardHeader><CardTitle>Ny ansökan</CardTitle><CardDescription>Admin får en notis och svarar här.</CardDescription></CardHeader>
        <CardContent><TimeOffRequestForm category={category} today={stockholmDateOf(now)} /></CardContent>
      </Card>
      <Card className="mb-6">
        <CardHeader><CardTitle>Kommande och pågående</CardTitle></CardHeader>
        <CardContent className="p-0">
          {upcoming.length === 0 ? <EmptyState icon={CalendarOff} title="Inga kommande ansökningar" /> : <ul className="divide-y divide-line">{upcoming.map((r) => <Row key={r.id} r={r} canCancel />)}</ul>}
        </CardContent>
      </Card>
      {past.length > 0 ? (
        <Card>
          <CardHeader><CardTitle>Tidigare</CardTitle></CardHeader>
          <CardContent className="p-0"><ul className="divide-y divide-line">{past.map((r) => <Row key={r.id} r={r} canCancel={false} />)}</ul></CardContent>
        </Card>
      ) : null}
    </div>
  );
}
