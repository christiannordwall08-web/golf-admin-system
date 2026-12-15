import { CalendarDays, Clock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { SickButton } from "@/components/employee/sick-button";
import { ApprovalBadge } from "@/components/schedule/shift-badges";
import { buttonVariants } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { formatDuration } from "@/domain/money";
import { dateStringToDbDate, formatDateLong, localToInstant, stockholmDateOf, stockholmYearMonth } from "@/domain/time";
import { hhmm } from "./_components/clock-labels";
import { addDaysToDateString } from "@/domain/time";
import { getPanelState } from "@/modules/bollplockare/server/panel";
import { listMyWorkEntries, summarizeByEmployee } from "@/modules/bollplockare/server/reports";
import { getRangeDay } from "@/modules/bollplockare/server/settings";
import { autoCloseForgottenEntries } from "@/modules/bollplockare/server/forgotten";
import { maybeRunSweeps } from "@/modules/bollplockare/server/sweeps";
import { requireEmployeeArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { countOpenShiftsICanTake } from "@/server/services/open-shifts";
import { approveShiftAction } from "./actions";
import { ClockPanel } from "./_components/clock-panel";

export const metadata: Metadata = { title: "Start" };

/** Bollplockarens startsida: klocka in/ut överst, sedan dagens och kommande arbetsdagar och månadens timmar. */
export default async function BollplockareHome() {
  const { session, employee } = await requireEmployeeArea("BOLLPLOCKARE");
  const db = getDb();
  const actor = toActor(session);
  const now = new Date();
  await maybeRunSweeps(db, now);
  await autoCloseForgottenEntries(db, now, { employeeId: employee.id }); // ett glömt pass från en tidigare dag får aldrig visas som pågående

  const today = stockholmDateOf(now);
  const ym = stockholmYearMonth(now);
  const first = `${ym.year}-${String(ym.month).padStart(2, "0")}-01`;
  const [panel, upcoming, entries, openShifts] = await Promise.all([
    getPanelState(db, actor, now),
    db.shift.findMany({
      where: { assignedEmployeeId: employee.id, openEnded: true, publicationStatus: "PUBLISHED", workStatus: { not: "CANCELLED" }, localDate: { gte: dateStringToDbDate(today) } },
      orderBy: { localDate: "asc" },
      take: 6,
    }),
    listMyWorkEntries(db, actor, { from: first, to: addDaysToDateString(first, 31) }),
    countOpenShiftsICanTake(db, actor, "BOLLPLOCKARE", now),
  ]);
  const days = await Promise.all(upcoming.map((s) => getRangeDay(db, s.localDate.toISOString().slice(0, 10))));
  const mine = summarizeByEmployee(entries)[0];
  const waitingPasses = entries.filter((e) => !e.open && e.approvedMinutes === null).length;

  return (
    <div className="mx-auto w-full max-w-xl">
      <PageHeader title={`Hej ${panel.firstName}!`} description="Din arbetspanel" />
      <ClockPanel initial={panel} />

      {openShifts > 0 ? (
        <Link href="/bollplockare/lediga-pass" className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm font-medium text-brand-800">
          <span>{openShifts === 1 ? "1 ledigt pass att ta" : `${openShifts} lediga pass att ta`}</span>
          <span aria-hidden>Visa →</span>
        </Link>
      ) : null}

      <section aria-label="Månadens timmar" className="mt-6 grid grid-cols-2 gap-3">
        <StatCard label="Arbetat denna månad" value={formatDuration(mine?.registeredMinutes ?? 0)} icon={Clock} hint={`${mine?.sessions ?? 0} pass`} />
        <StatCard label="Godkänt av Admin" value={formatDuration(mine?.approvedMinutes ?? 0)} hint={waitingPasses > 0 ? `${waitingPasses} ${waitingPasses === 1 ? "pass väntar" : "pass väntar"} på Admin` : "Allt är godkänt"} />
      </section>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Kommande arbetsdagar</CardTitle>
          <CardDescription>Du arbetar tills alla bollar är plockade. Incheckning öppnar före rangens stängning.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {upcoming.length === 0 ? (
            <EmptyState icon={CalendarDays} title="Inga kommande arbetsdagar" />
          ) : (
            <ul className="divide-y divide-line">
              {upcoming.map((s, i) => {
                const date = s.localDate.toISOString().slice(0, 10);
                const day = days[i];
                return (
                  <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-sm">
                    <span className="min-w-36 font-medium first-letter:uppercase">{formatDateLong(localToInstant(date, "12:00"))}{date === today ? " (idag)" : ""}</span>
                    <span className="tabular-nums text-ink-muted">{day.closed ? "Rangen stängd" : `Stänger ${day.closeTime?.replace(":", ".")} · in från ${day.earliestCheckIn ? hhmm(day.earliestCheckIn.toISOString()) : "–"}`}</span>
                    <ApprovalBadge status={s.approvalStatus} />
                    {s.approvalStatus === "PENDING" && !(date <= today && (panel.active || panel.finished)) && date >= today ? (
                      <form action={approveShiftAction} className="ml-auto">
                        <input type="hidden" name="shiftId" value={s.id} />
                        <SubmitButton size="sm" pendingText="Sparar…">Jag kommer</SubmitButton>
                      </form>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* Mitt schema och Ledighet finns i menyn; här bara den handling som inte syns där. */}
      <div className="mt-6">
        <Link href="/bollplockare/byten/ny" className={buttonVariants({ variant: "secondary", size: "lg", className: "w-full sm:w-auto" })}>Jag kan inte jobba mitt pass</Link>
      </div>
      <SickButton category="BOLLPLOCKARE" />
    </div>
  );
}
