import { Clock } from "lucide-react";
import type { Metadata } from "next";
import { MonthNav } from "@/components/layout/month-nav";
import { OvertimeCard } from "@/components/overtime/overtime-card";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { parseMonthParam } from "@/domain/calendar";
import { formatDuration } from "@/domain/money";
import { addDaysToDateString, formatDateLong, formatMonthYear, localToInstant } from "@/domain/time";
import { listMyWorkEntries, summarizeByEmployee } from "@/modules/bollplockare/server/reports";
import { requireEmployeeArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { hhmm } from "../_components/clock-labels";

export const metadata: Metadata = { title: "Mina timmar" };

/** Mina arbetade timmar: bara de egna, med registrerad och godkänd tid skilda åt. */
export default async function Page({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { session } = await requireEmployeeArea("BOLLPLOCKARE");
  const now = new Date();
  const ym = parseMonthParam((await searchParams).m, now);
  const first = `${ym.year}-${String(ym.month).padStart(2, "0")}-01`;
  const rows = (await listMyWorkEntries(getDb(), toActor(session), { from: first, to: addDaysToDateString(first, 30) })).filter((r) => r.workDate.startsWith(first.slice(0, 7)));
  const sum = summarizeByEmployee(rows)[0];
  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader title="Mina timmar" description={formatMonthYear(ym.year, ym.month)} actions={<MonthNav basePath="/bollplockare/timmar" ym={ym} now={now} />} />
      <section aria-label="Sammanfattning" className="mb-6 grid gap-3 sm:grid-cols-3">
        <StatCard label="Du har jobbat" value={formatDuration(sum?.registeredMinutes ?? 0)} icon={Clock} hint={`${sum?.sessions ?? 0} pass`} />
        <StatCard label="Godkänt av Admin" value={formatDuration(sum?.approvedMinutes ?? 0)} hint="Det här får du betalt för" />
        <StatCard label="Väntar på Admin" value={formatDuration(sum?.pendingMinutes ?? 0)} hint="Admin har inte granskat den än" />
      </section>
      {rows.length === 0 ? (
        <Card><EmptyState icon={Clock} title="Inga arbetspass den här månaden" /></Card>
      ) : (
        <TableWrap>
          <Table>
            <thead><tr><Th>Dag</Th><Th>Tid</Th><Th align="right">Jobbat</Th><Th>Läge</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.entryId}>
                  <Td className="font-medium first-letter:uppercase">{formatDateLong(localToInstant(r.workDate, "12:00"))}</Td>
                  <Td className="tabular-nums">{r.startedAt ? hhmm(r.startedAt.toISOString()) : "–"}–{r.endedAt ? hhmm(r.endedAt.toISOString()) : "pågår"}</Td>
                  <Td align="right" className="font-medium">{formatDuration(r.registeredMinutes)}</Td>
                  <Td>
                    {r.open ? <Badge tone="info">Pågår</Badge> : r.approvedMinutes !== null ? <Badge tone="success">Godkänt</Badge> : <Badge tone="warning">Väntar på Admin</Badge>}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </TableWrap>
      )}
      <OvertimeCard category="BOLLPLOCKARE" />
      <p className="mt-4 text-xs text-ink-muted">&quot;Du har jobbat&quot; är tiden du checkat in. &quot;Godkänt&quot; betyder att Admin har granskat den och att den räknas till din lön. Du ser bara dina egna timmar.</p>
    </div>
  );
}
