import type { Metadata } from "next";
import { EmployeeHours } from "@/components/employee/pages";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { monthParam, parseMonthParam, shiftMonth } from "@/domain/calendar";
import { formatDuration } from "@/domain/money";
import { addDaysToDateString, formatDateLong, localToInstant } from "@/domain/time";
import { listMyWorkEntries } from "@/modules/bollplockare/server/reports";
import { requireEmployeeArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { listMyPayrollAdjustments } from "@/server/services/payroll-adjustments";

export const metadata: Metadata = { title: "Mina timmar" };

/**
 * Golfshops "Mina timmar": schemat (EmployeeHours) och, under det, tiden som faktiskt räknas till lönen: registrerad tid efter rast
 * och extra tid, godkänd tid per pass och justeringar efter att månaden stängts. Bara den inloggades egna uppgifter.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { session } = await requireEmployeeArea("GOLFSHOP");
  const sp = await searchParams;
  const ym = parseMonthParam(sp.m, new Date());
  const first = `${monthParam(ym)}-01`;
  const last = addDaysToDateString(`${monthParam(shiftMonth(ym, 1))}-01`, -1);
  const actor = toActor(session);
  const [entries, adjustments] = await Promise.all([
    listMyWorkEntries(getDb(), actor, { from: first, to: last, category: "GOLFSHOP" }),
    listMyPayrollAdjustments(getDb(), actor, { category: "GOLFSHOP", ...ym }),
  ]);
  const rows = entries.filter((r) => r.status !== "VOID").sort((a, b) => a.workDate.localeCompare(b.workDate));
  const approved = rows.reduce((n, r) => n + (r.approvedMinutes ?? 0), 0);
  const adjustmentMinutes = adjustments.reduce((n, a) => n + a.minutesDelta, 0);

  return (
    <>
      <EmployeeHours category="GOLFSHOP" searchParams={Promise.resolve(sp)} />
      {rows.length > 0 || adjustments.length > 0 ? (
        <Card className="mt-6 overflow-hidden">
          <div className="border-b border-line px-4 py-3">
            <h2 className="text-base font-semibold">Tid som räknas till lönen</h2>
            <p className="mt-1 text-sm text-ink-muted">
              Godkänt av Admin{adjustmentMinutes !== 0 ? " inklusive justeringar" : ""}: <b>{formatDuration(approved + adjustmentMinutes)}</b>. Rasten är avdragen och godkänd extra tid är med.
            </p>
          </div>
          {rows.length > 0 ? (
            <TableWrap className="rounded-none border-0 shadow-none">
              <Table>
                <thead><tr><Th>Dag</Th><Th align="right">Rast</Th><Th align="right">Extra tid</Th><Th align="right">Registrerad</Th><Th align="right">Godkänd</Th><Th>Läge</Th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.entryId}>
                      <Td className="first-letter:uppercase">{formatDateLong(localToInstant(r.workDate, "12:00"))}</Td>
                      <Td align="right">{r.pausedMinutes ? `${r.pausedMinutes} min` : "–"}</Td>
                      <Td align="right">{r.overtimeMinutes ? `${r.overtimeMinutes} min` : "–"}</Td>
                      <Td align="right">{formatDuration(r.registeredMinutes)}</Td>
                      <Td align="right" className="font-medium">{r.approvedMinutes === null ? "–" : formatDuration(r.approvedMinutes)}</Td>
                      <Td>{r.approvedMinutes !== null ? <Badge tone="success">Godkänt</Badge> : <Badge tone="warning">Väntar på Admin</Badge>}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </TableWrap>
          ) : null}
          {adjustments.length > 0 ? (
            <ul className="divide-y divide-line border-t border-line text-sm">
              {adjustments.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-2.5">
                  <span>Justering</span>
                  <span className="first-letter:uppercase">{formatDateLong(localToInstant(a.date, "12:00"))}</span>
                  <b>{a.minutesDelta > 0 ? "+" : ""}{formatDuration(a.minutesDelta)}</b>
                  <span className="text-ink-muted">{a.reason}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </Card>
      ) : null}
    </>
  );
}
