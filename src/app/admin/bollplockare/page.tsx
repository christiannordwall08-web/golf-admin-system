import { AlarmClock, CircleCheck, Hourglass, ShieldAlert, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { formatDuration } from "@/domain/money";
import { formatDateLong, formatDateShort, formatMonthYear, formatTime, localToInstant } from "@/domain/time";
import { formatHms } from "@/app/bollplockare/_components/clock-labels";
import { getBollplockareLive } from "@/modules/bollplockare/server/live";
import { maybeRunSweeps } from "@/modules/bollplockare/server/sweeps";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { PresenceCard } from "@/components/presence/presence-card";
import { reviewHref } from "@/domain/review-back";
import { StateBadge } from "./_components/status";

export const metadata: Metadata = { title: "Bollplockare" };

/** Admins överblick: vem ska arbeta, vem är incheckad, vem har glömt att checka ut, vilka pass kräver granskning och månadens timmar. */
export default async function Page() {
  const session = await requireAdminArea();
  const db = getDb();
  const now = new Date();
  await maybeRunSweeps(db, now);
  const live = await getBollplockareLive(db, toActor(session), now);
  const p = live.people;
  const checkedIn = p.filter((x) => x.state === "ACTIVE" || x.state === "PAUSED");
  const overdue = checkedIn.filter((x) => x.overdue);
  const waiting = p.filter((x) => x.state === "SCHEDULED" || x.state === "AWAITING_CHECK_IN");
  const done = p.filter((x) => ["COMPLETED", "NEEDS_REVIEW", "APPROVED"].includes(x.state));
  const review = p.filter((x) => x.needsReview);

  return (
    <>
      <AutoRefresh seconds={30} />
      <PageHeader
        title="Bollplockare"
        description={`Överblick · uppdateras var 30:e sekund · ${formatDateLong(localToInstant(live.today, "12:00"))}`}
        actions={
          <>
            <Link href="/admin/bollplockare/planering" className={buttonVariants({ variant: "secondary" })}>Planera dagar</Link>
            <Link href="/admin/bollplockare/skylt" className={buttonVariants({ variant: "secondary" })}>Skylt med QR-kod</Link>
            <Link href="/admin/rapporter?kat=bollplockare" className={buttonVariants({ variant: "primary" })}>Godkänn tid och lön</Link>
          </>
        }
      />

      <PresenceCard actor={toActor(session)} now={now} />

      <section aria-label="Läget just nu" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Incheckade nu" value={checkedIn.length} icon={Users} hint="Har checkat in och inte ut" />
        <StatCard label="Kan ha glömt att checka ut" value={overdue.length} icon={ShieldAlert} hint={`Incheckade längre än ${live.settings.clockOutReminderMinutes} min`} />
        <StatCard label="Ej incheckade" value={waiting.length} icon={Hourglass} hint="Schemalagda idag" />
        <StatCard label="Klara idag" value={done.length} icon={CircleCheck} />
      </section>

      <Card className="mt-6">
        <CardHeader><CardTitle>Bollplockare idag</CardTitle><CardDescription>Vem som är incheckad och sedan när. Bollplockarna visar att de är på plats genom att scanna koden på skylten. Ett pass som inte checkas ut stängs automatiskt efter {live.settings.maxShiftMinutes} min.</CardDescription></CardHeader>
        <CardContent className="p-0">
          {p.length === 0 ? (
            <EmptyState icon={AlarmClock} title="Ingen bollplockare är schemalagd idag">Lägg in dagar under <Link href="/admin/bollplockare/planering" className="underline">Planera dagar</Link>.</EmptyState>
          ) : (
            <TableWrap className="rounded-none border-0 shadow-none">
              <Table>
                <thead><tr><Th>Anställd</Th><Th>Rangen stänger / checka in från</Th><Th>Status</Th><Th>Incheckad</Th><Th align="right">Tid</Th><Th>Kontroll</Th><Th /></tr></thead>
                <tbody>
                  {p.map((x) => (
                    <tr key={x.shiftId}>
                      <Td className="font-medium">{x.name}</Td>
                      <Td className="tabular-nums">{x.closeTime?.replace(":", ".") ?? "Stängt"}{x.earliestCheckIn ? <span className="text-ink-muted"> · in från {formatTime(x.earliestCheckIn)}</span> : null}</Td>
                      <Td>
                        <StateBadge state={x.state} />
                        {!x.published ? <Badge tone="neutral" className="ml-1">Utkast</Badge> : null}
                        {x.overdue ? <Badge tone="warning" className="ml-1">Kan ha glömt att checka ut</Badge> : null}
                      </Td>
                      <Td className="tabular-nums">{x.startedAt ? formatTime(x.startedAt) : "–"}{x.endedAt ? `–${formatTime(x.endedAt)}` : ""}</Td>
                      <Td align="right" className="tabular-nums">{x.workedSeconds !== null ? formatHms(x.workedSeconds) : x.registeredMinutes !== null ? formatDuration(x.registeredMinutes) : "–"}</Td>
                      <Td>{x.witnessStatus === "OK" ? <Badge tone="success">Bekräftad</Badge> : x.witnessStatus === "MISSING" ? <Badge tone="danger">Ifrågasatt</Badge> : x.hasPhoto ? <Badge tone="neutral">Foto</Badge> : "–"}</Td>
                      <Td>{x.entryId ? <Link href={reviewHref(x.entryId, "/admin/bollplockare")} className="text-brand-700 hover:underline">Öppna</Link> : null}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </TableWrap>
          )}
        </CardContent>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Pass som kräver granskning idag</CardTitle><CardDescription>Glömd utcheckning, mycket kort eller långt pass, saknat foto eller ifrågasatt närvaro. Ingen tid betalas ut förrän du godkänt den.</CardDescription></CardHeader>
          <CardContent className="p-0">
            {review.length === 0 ? <EmptyState title="Inget att granska idag" /> : (
              <ul className="divide-y divide-line">
                {review.map((x) => (
                  <li key={x.shiftId} className="px-5 py-3 text-sm">
                    <Link href={x.entryId ? reviewHref(x.entryId, "/admin/bollplockare") : "/admin/bollplockare"} className="font-medium text-brand-800 hover:underline">{x.name}</Link>
                    <span className="text-ink-muted"> · {x.startedAt ? formatTime(x.startedAt) : "–"}–{x.endedAt ? formatTime(x.endedAt) : "–"}</span>
                    {x.reviewReasons.length > 0 ? <p className="mt-0.5 text-xs text-ink-muted">{x.reviewReasons.join(" · ")}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Kommande arbetsdagar</CardTitle><CardDescription>Nästa 14 dagarna.</CardDescription></CardHeader>
          <CardContent className="p-0">
            {live.upcoming.length === 0 ? <EmptyState title="Inga kommande dagar" /> : (
              <ul className="divide-y divide-line">
                {live.upcoming.map((u) => (
                  <li key={u.shiftId} className="flex flex-wrap items-center gap-x-3 px-5 py-2.5 text-sm">
                    <span className="min-w-28 font-medium first-letter:uppercase">{formatDateShort(localToInstant(u.date, "12:00"))}</span><span>{u.name}</span>
                    <span className="text-ink-muted">stänger {u.closeTime?.replace(":", ".") ?? "–"}</span>
                    {!u.published ? <Badge tone="neutral">Utkast</Badge> : u.approvalStatus === "PENDING" ? <Badge tone="warning">Ej bekräftat</Badge> : u.approvalStatus === "CHANGE_REQUESTED" ? <Badge tone="warning">Ändring begärd</Badge> : <Badge tone="success">Bekräftat</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader><CardTitle>Registrerade timmar {formatMonthYear(live.month.year, live.month.month)}</CardTitle><CardDescription>Per bollplockare. Bara godkänd tid ger ersättning.</CardDescription></CardHeader>
        <CardContent className="p-0">
          {live.month.totals.length === 0 ? <EmptyState title="Inga avslutade pass den här månaden" /> : (
            <TableWrap className="rounded-none border-0 shadow-none">
              <Table>
                <thead><tr><Th>Anställd</Th><Th align="right">Pass</Th><Th align="right">Registrerat</Th><Th align="right">Godkänt</Th><Th align="right">Väntar</Th><Th align="right">Kräver granskning</Th></tr></thead>
                <tbody>
                  {live.month.totals.map((t) => (
                    <tr key={t.employeeId}>
                      <Td className="font-medium">{t.employeeName}</Td><Td align="right">{t.sessions}</Td><Td align="right">{formatDuration(t.registeredMinutes)}</Td>
                      <Td align="right">{formatDuration(t.approvedMinutes)}</Td><Td align="right">{formatDuration(t.pendingMinutes)}</Td>
                      <Td align="right">{t.needsReview || "–"}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </TableWrap>
          )}
        </CardContent>
      </Card>
    </>
  );
}
