import { ArrowLeft, Archive } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { formatDuration, formatSek } from "@/domain/money";
import { formatDateShort, formatMonthYear } from "@/domain/time";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { listReportArchive } from "@/server/services/monthly-report";

export const metadata: Metadata = { title: "Rapportarkiv" };

/** Alla stängda månader, senaste först. Därifrån öppnas månadens rapport, med varje persons rapport, som PDF eller Excel. */
export default async function ArchivePage() {
  const session = await requireAdminArea();
  const rows = await listReportArchive(getDb(), toActor(session));
  return (
    <>
      <Link href="/admin/rapporter" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Godkänn tid & lön</Link>
      <PageHeader title="Rapportarkiv" description="Alla månader som är stängda för lön. Det som är stängt kan inte ändras." />
      <Card>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <EmptyState icon={Archive} title="Ingen månad är stängd än">När du stänger en månad för lön hamnar den här.</EmptyState>
          ) : (
            <TableWrap className="rounded-none border-0 shadow-none">
              <Table>
                <thead><tr><Th>Månad</Th><Th>Stängd</Th><Th align="right">Godkänd tid</Th><Th align="right">Ersättning vid låsning (exkl. semesterersättning)</Th><Th align="right">Justeringar efter låsning</Th><Th>Ladda ner</Th></tr></thead>
                <tbody>
                  {rows.map((r) => {
                    const m = `${r.year}-${String(r.month).padStart(2, "0")}`;
                    return (
                      <tr key={m}>
                        <Td className="font-medium first-letter:uppercase"><Link href={`/admin/rapporter?m=${m}`} className="text-brand-700 hover:underline">{formatMonthYear(r.year, r.month)}</Link></Td>
                        <Td>{r.lockedAt ? formatDateShort(r.lockedAt) : "–"}{r.lockedBy ? ` av ${r.lockedBy}` : ""}</Td>
                        <Td align="right">{formatDuration(r.approvedMinutes)}</Td>
                        <Td align="right">{formatSek(r.compensationOre)}</Td>
                        <Td align="right">{r.adjustments ? `${r.adjustments} st · ${r.adjustmentOre > 0 ? "+" : ""}${formatSek(r.adjustmentOre)}` : "–"}</Td>
                        <Td>
                          <a href={`/admin/rapporter/export?m=${m}&format=xlsx`} className="text-brand-700 hover:underline">Excel</a>
                          <span className="mx-2 text-ink-muted">·</span>
                          <a href={`/admin/rapporter/export?m=${m}`} className="text-brand-700 hover:underline">CSV</a>
                          <span className="mx-2 text-ink-muted">·</span>
                          <a href={`/admin/rapporter/export?m=${m}&format=paxml`} className="text-brand-700 hover:underline">PAXml</a>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            </TableWrap>
          )}
        </CardContent>
      </Card>
    </>
  );
}
