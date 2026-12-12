import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { auditActionLabel, auditEntityLabel } from "@/domain/audit-labels";
import { formatDayShort } from "@/domain/date-format";
import { addDaysToDateString, formatTime, localToInstant, stockholmDateOf } from "@/domain/time";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { listAuditLog } from "@/server/queries/audit";

export const metadata: Metadata = { title: "Ändringslogg" };

const dateOk = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
const fmt = (d: Date) => `${formatDayShort(stockholmDateOf(d))} ${formatTime(d)}`;

export default async function Page({ searchParams }: { searchParams: Promise<{ fran?: string; till?: string; handelse?: string; fore?: string }> }) {
  const session = await requireAdminArea();
  const sp = await searchParams;
  const today = stockholmDateOf(new Date());
  const from = dateOk(sp.fran) ?? addDaysToDateString(today, -7);
  const to = dateOk(sp.till) ?? today;
  const beforeMs = sp.fore && /^\d{10,16}$/.test(sp.fore) ? Number(sp.fore) : undefined;
  const { rows, nextBefore, actions } = await listAuditLog(getDb(), toActor(session), {
    from: localToInstant(from, "00:00"),
    to: localToInstant(addDaysToDateString(to, 1), "00:00"),
    action: sp.handelse && actions_ok(sp.handelse) ? sp.handelse : undefined,
    before: beforeMs ? new Date(beforeMs) : undefined,
  });
  const next = nextBefore ? new URLSearchParams({ fran: from, till: to, ...(sp.handelse ? { handelse: sp.handelse } : {}), fore: String(nextBefore.getTime()) }).toString() : null;

  return (
    <>
      <PageHeader title="Ändringslogg" description="Vem som gjorde vad och när. Loggen kan inte ändras eller raderas och innehåller aldrig lösenord eller koder." />
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3" role="search">
        <div><label htmlFor="fran" className="mb-1 block text-xs text-ink-muted">Från</label><Input id="fran" name="fran" type="date" defaultValue={from} className="w-40" /></div>
        <div><label htmlFor="till" className="mb-1 block text-xs text-ink-muted">Till</label><Input id="till" name="till" type="date" defaultValue={to} className="w-40" /></div>
        <div>
          <label htmlFor="handelse" className="mb-1 block text-xs text-ink-muted">Händelse</label>
          <select id="handelse" name="handelse" defaultValue={sp.handelse ?? ""} className="h-10 rounded-lg border border-field bg-white px-3 text-sm">
            <option value="">Alla</option>
            {actions.map((a) => <option key={a} value={a}>{auditActionLabel(a)}</option>)}
          </select>
        </div>
        <Button type="submit" variant="secondary">Visa</Button>
      </form>

      {rows.length === 0 ? (
        <Card><EmptyState title="Inga händelser">Inga händelser hittades med de här filtren.</EmptyState></Card>
      ) : (
        <TableWrap>
          <Table>
            <thead><tr><Th>Tid</Th><Th>Vem</Th><Th>Händelse</Th><Th>Gäller</Th><Th>Detaljer</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <Td className="tabular-nums">{fmt(r.at)}</Td>
                  <Td>{r.actor ?? <Badge tone="neutral">Systemet</Badge>}</Td>
                  <Td className="font-medium">{auditActionLabel(r.action)}</Td>
                  <Td className="text-ink-muted">{auditEntityLabel(r.entityType)}</Td>
                  <Td className="max-w-md whitespace-normal">
                    {r.details ? <details><summary className="cursor-pointer text-brand-700">Visa detaljer (teknisk vy)</summary><pre className="mt-1 overflow-x-auto rounded bg-stone-50 p-2 text-xs">{JSON.stringify(r.details, null, 2)}</pre></details> : <span className="text-ink-muted">–</span>}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </TableWrap>
      )}
      {next ? <p className="mt-4"><Link href={`/admin/logg?${next}`} className="text-brand-700 hover:underline">Äldre händelser →</Link></p> : null}
      <Notice tone="info" className="mt-6">Visar de senaste händelserna först, {rows.length} åt gången. Spårbarheten gäller ändringar av personal, löner, scheman, arbetstid och inloggningar.</Notice>
    </>
  );
}

/** Händelsekoder är versaler och understreck. */
function actions_ok(v: string): boolean {
  return /^[A-Z_]{3,60}$/.test(v);
}
