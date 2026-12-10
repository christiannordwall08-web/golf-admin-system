import { CalendarOff } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { SectionTabs, adminRequestTabs } from "@/components/layout/section-tabs";
import { PageHeader } from "@/components/ui/page-header";
import { CATEGORY_LABEL } from "@/domain/roles";
import { summarizeTimeOffShifts } from "@/domain/time-off";
import { formatDateShort, localToInstant } from "@/domain/time";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { getAdminRequestCounts } from "@/server/queries/dashboard";
import { TIME_OFF_KIND_LABEL, TIME_OFF_STATUS_LABEL, type TimeOffAdminRow, type TimeOffRow, listTimeOffForAdmin } from "@/server/services/time-off";
import { DecideForm } from "./decide-form";

export const metadata: Metadata = { title: "Ledighet" };

const fmt = (d: string) => formatDateShort(localToInstant(d, "12:00"));
const period = (r: Pick<TimeOffRow, "startDate" | "endDate">) => (r.startDate === r.endDate ? fmt(r.startDate) : `${fmt(r.startDate)} – ${fmt(r.endDate)}`);

function Conflicts({ r }: { r: TimeOffAdminRow }) {
  if (r.conflicts.length === 0) return <span className="text-xs text-ink-muted">Inga pass krockar.</span>;
  return (
    <span className="text-xs text-warning-700">
      {r.conflicts.length} pass krockar ({r.conflicts.slice(0, 6).map((c) => `${fmt(c.date)}${c.category !== r.category ? ` som ${CATEGORY_LABEL[c.category].toLowerCase()}` : ""}`).join(", ")}{r.conflicts.length > 6 ? " …" : ""}).{" "}
      <Link href={`/admin/schema?m=${r.startDate.slice(0, 7)}`} className="font-medium underline">Öppna schemat</Link>
    </span>
  );
}

export default async function Page() {
  const session = await requireAdminArea();
  const now = new Date();
  const [{ pending, upcoming, history }, counts] = await Promise.all([listTimeOffForAdmin(getDb(), toActor(session), now), getAdminRequestCounts(getDb(), toActor(session), now)]);
  return (
    <>
      <SectionTabs tabs={adminRequestTabs(counts)} active="/admin/ledighet" />
      <PageHeader title="Ledighet" description="Ansökningar om ledighet och dagar då personalen inte kan jobba. När du godkänner kan personens pass under perioden läggas ut som lediga pass, så att någon annan kan ta dem." />
      <Card className="mb-6">
        <CardHeader><CardTitle>Väntar på svar ({pending.length})</CardTitle></CardHeader>
        <CardContent className="p-0">
          {pending.length === 0 ? <EmptyState icon={CalendarOff} title="Inga väntande ansökningar" /> : (
            <ul className="divide-y divide-line">
              {pending.map((r) => (
                <li key={r.id} className="flex flex-col gap-2 px-5 py-4 text-sm">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <b>{r.employeeName}</b><Badge tone="neutral">{CATEGORY_LABEL[r.category]}</Badge>
                    <span className="tabular-nums">{period(r)}</span><span>{TIME_OFF_KIND_LABEL[r.kind]}</span>
                    {r.note ? <span className="text-ink-muted italic">{r.note}</span> : null}
                  </div>
                  <Conflicts r={r} />
                  <DecideForm id={r.id} summary={summarizeTimeOffShifts(r.conflicts.map((c) => c.outcome))} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card className="mb-6">
        <CardHeader><CardTitle>Godkänd ledighet framåt</CardTitle><CardDescription>Vid schemaläggning varnas du om personen har ledigt.</CardDescription></CardHeader>
        <CardContent className="p-0">
          {upcoming.length === 0 ? <EmptyState title="Ingen godkänd ledighet framåt" /> : (
            <ul className="divide-y divide-line">
              {upcoming.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm">
                  <b className="min-w-36">{r.employeeName}</b><span className="tabular-nums">{period(r)}</span><span>{TIME_OFF_KIND_LABEL[r.kind]}</span>
                  <span className="ml-auto"><Conflicts r={r} /></span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {history.length > 0 ? (
        <Card>
          <CardHeader><CardTitle>Senaste historik</CardTitle></CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y divide-line">
              {history.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm">
                  <b className="min-w-36">{r.employeeName}</b><span className="tabular-nums">{period(r)}</span><span>{TIME_OFF_KIND_LABEL[r.kind]}</span>
                  <Badge tone={r.status === "APPROVED" ? "success" : r.status === "DENIED" ? "danger" : "neutral"}>{TIME_OFF_STATUS_LABEL[r.status]}</Badge>
                  {r.decidedBy ? <span className="text-xs text-ink-muted">{r.decidedBy}{r.decisionComment ? `: ${r.decisionComment}` : ""}</span> : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
