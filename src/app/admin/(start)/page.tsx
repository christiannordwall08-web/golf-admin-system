import { AlarmClock, CalendarClock, CircleDollarSign, Clock, FileEdit, Hourglass, ShieldCheck, Users, Repeat, UserCheck, Wallet } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AdminTag, ApprovalBadge, CategoryBadge, PhaseBadge } from "@/components/schedule/shift-badges";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { formatDuration, formatSek } from "@/domain/money";
import { formatDateShort, formatMonthYear, formatTime, formatTimeRange, stockholmDateOf } from "@/domain/time";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { getAdminDashboard } from "@/server/queries/dashboard";
import { getClosingForDate } from "@/server/services/daily-closing";
import { getPublishDue } from "@/server/services/schedule-flow";
import { ArrowRight, MessagesSquare } from "lucide-react";
import { BarChart } from "@/components/charts/bar-chart";
import { addDaysToDateString } from "@/domain/time";
import { chatViewer } from "@/server/chat-viewer";
import { countUnreadChat } from "@/server/services/chat";
import { getClosingsForPeriod } from "@/server/services/closing-export";

export const metadata: Metadata = { title: "Översikt" };

/** Samma visning som i schemat: bollplockarpass har ingen fast sluttid. */
const shiftTime = (s: { openEnded: boolean; startsAt: Date; endsAt: Date }) =>
  s.openEnded ? `in från ${formatTime(s.startsAt)} (ingen fast sluttid)` : formatTimeRange(s.startsAt, s.endsAt);
const katParam = (c: "GOLFSHOP" | "BOLLPLOCKARE") => (c === "GOLFSHOP" ? "golfshop" : "bollplockare");

export default async function AdminHome() {
  // Samma kontroll som layouten: en sida ska aldrig förlita sig på att en layout körts.
  const session = await requireAdminArea();
  const now = new Date();
  const [d, closingToday] = await Promise.all([
    getAdminDashboard(getDb(), toActor(session), now),
    getClosingForDate(getDb(), toActor(session), stockholmDateOf(now)),
  ]);
  // "Att göra": det som väntar på admin, med en knapp till rätt ställe. Visar bara det som har något att göra.
  const db = getDb();
  const today = stockholmDateOf(now);
  const [chatUnread, recent] = await Promise.all([
    countUnreadChat(db, chatViewer(session)),
    getClosingsForPeriod(db, toActor(session), { kind: "custom", from: addDaysToDateString(today, -13), to: today, label: "", key: "" }, now),
  ]);
  const [publishDue, overtimePending, timeOffPending, needsReview] = await Promise.all([
    getPublishDue(db, now),
    db.overtimeRequest.count({ where: { status: "PENDING" } }),
    db.timeOffRequest.count({ where: { status: "PENDING", endDate: { gte: new Date(stockholmDateOf(now)) } } }),
    db.workTimeEntry.count({ where: { status: "PRELIMINARY", registeredEndsAt: { not: null }, bollplockareSession: { needsReview: true } } }),
  ]);
  const todo = [
    ...publishDue.map((d) => ({ n: 1, text: () => `Schemat för ${d.label} har inte skickats ut än. Det brukar gå ut omkring den 15:e`, href: `/admin/schema?kat=${d.category === "GOLFSHOP" ? "golfshop" : "bollplockare"}&m=${d.year}-${String(d.month).padStart(2, "0")}`, cta: "Öppna schemat" })),
    { n: d.actions.openSwapRequests, text: (n: number) => `${n} ${n === 1 ? "passbyte väntar" : "passbyten väntar"} på ditt beslut`, href: "/admin/passbyten", cta: "Besluta" },
    { n: d.actions.openShiftsToAssign, text: (n: number) => `${n} ${n === 1 ? "ledigt pass har" : "lediga pass har"} intresseanmälningar. Välj vem som får passet`, href: "/admin/lediga-pass", cta: "Välj person" },
    { n: timeOffPending, text: (n: number) => `${n} ${n === 1 ? "ledighetsansökan väntar" : "ledighetsansökningar väntar"} på ditt svar`, href: "/admin/ledighet", cta: "Svara" },
    { n: overtimePending, text: (n: number) => `${n} ${n === 1 ? "rapport om extra tid väntar" : "rapporter om extra tid väntar"} på ditt svar`, href: "/admin/rapporter?extra=1#extra-tid", cta: "Svara" },
    { n: needsReview, text: (n: number) => `${n} ${n === 1 ? "bollplockarpass" : "bollplockarpass"} behöver kontrolleras`, href: "/admin/rapporter?kat=bollplockare&status=NEEDS_REVIEW", cta: "Kontrollera" },
    {
      n: d.actions.draftShifts,
      text: (n: number) => `${n} ${n === 1 ? "pass är inlagt" : "pass är inlagda"} men inte publicerade (personalen ser dem inte än)${d.actions.firstDraft ? `. Det första ligger i ${formatMonthYear(d.actions.firstDraft.year, d.actions.firstDraft.month)}` : ""}`,
      href: d.actions.firstDraft ? `/admin/schema?kat=${katParam(d.actions.firstDraft.category)}&m=${d.actions.firstDraft.year}-${String(d.actions.firstDraft.month).padStart(2, "0")}` : "/admin/schema",
      cta: "Öppna schemat",
    },
    { n: chatUnread, text: (n: number) => `${n} ${n === 1 ? "oläst meddelande" : "olästa meddelanden"} i chatten`, href: "/admin/chatt", cta: "Läs" },
  ].filter((t) => t.n > 0);
  const hour = Number(new Intl.DateTimeFormat("sv-SE", { hour: "numeric", timeZone: "Europe/Stockholm" }).format(now));
  const greeting = hour < 10 ? "God morgon" : hour >= 18 ? "God kväll" : "Hej";
  const ongoing = d.today.filter((s) => s.phase === "ONGOING").length;
  const todayPeople = new Set(d.today.map((s) => s.employeeId)).size;

  return (
    <>
      <PageHeader
        title={`${greeting} ${session.user.firstName ?? ""}`.trim()}
        description={`Översikt över personal, timmar och schema · ${formatMonthYear(d.year, d.month)}`}
        actions={
          <>
            <Link href="/admin/personal" className={buttonVariants({ variant: "secondary" })}>Personal</Link>
            <Link href="/admin/schema" className={buttonVariants({ variant: "primary" })}>Se scheman</Link>
          </>
        }
      />

      <Card className="mb-6 border-2 border-brand-200">
        <CardHeader><CardTitle>Att göra</CardTitle><CardDescription>{todo.length > 0 ? "Det här väntar på dig." : "Inget väntar på dig just nu."}</CardDescription></CardHeader>
        {todo.length > 0 ? (
          <CardContent className="p-0">
            <ul className="divide-y divide-line">
              {todo.map((t) => (
                <li key={t.href} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                  <span className="font-medium">{t.text(t.n)}</span>
                  <Link href={t.href} className={buttonVariants({ variant: "primary", size: "sm" })}>{t.cta} <ArrowRight className="size-4" aria-hidden /></Link>
                </li>
              ))}
            </ul>
          </CardContent>
        ) : null}
      </Card>

      <section aria-label="Idag" className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rise-in"><StatCard label="Jobbar idag" value={todayPeople} icon={CalendarClock} hint={`${d.today.length} pass · ${ongoing} pågår just nu enligt schema`} /></div>
        <div className="rise-in [animation-delay:60ms]"><StatCard label="Dagens summa" value={closingToday ? formatSek(closingToday.dayTotalOre) : "–"} icon={Wallet} hint={closingToday ? "Från dagens dagsavslut" : "Inget dagsavslut inskickat än"} /></div>
        <div className="rise-in [animation-delay:120ms]"><StatCard label="Att svara på" value={d.actions.openSwapRequests + timeOffPending + overtimePending} icon={Repeat} hint="Passbyten att besluta, ledighet och extra tid" /></div>
        <div className="rise-in [animation-delay:180ms]"><StatCard label="Olästa i chatten" value={chatUnread} icon={MessagesSquare} hint="Från personal och grupper" /></div>
      </section>

      <Card className="mb-6">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
          <div><CardTitle>Omsättning, senaste två veckorna</CardTitle><CardDescription>Dagens summa ur dagsavsluten. Streckad linje = avslut saknas.</CardDescription></div>
          <Link href="/admin/ekonomi" className={buttonVariants({ variant: "secondary", size: "sm" })}>Ekonomi <ArrowRight className="size-4" aria-hidden /></Link>
        </CardHeader>
        <CardContent>
          <BarChart
            title="Omsättning per dag, senaste två veckorna"
            data={recent.days.map((x) => ({ key: x.date, label: `${Number(x.date.slice(8))}/${Number(x.date.slice(5, 7))}`, value: x.totalOre, detail: x.missing ? "avslut saknas" : undefined, missing: x.missing }))}
            formatValue={formatSek}
            formatAxis={(v) => (v >= 1_000_00 ? `${Math.round(v / 1_000_00)} tkr` : `${Math.round(v / 100)} kr`)}
            labelEvery={2}
            emptyText="Inga dagsavslut de senaste två veckorna."
          />
        </CardContent>
      </Card>

      <details className="group mb-6 rounded-card border border-line bg-white shadow-card">
        <summary className="cursor-pointer px-5 py-3 text-sm font-medium text-ink-muted">Fler siffror för månaden</summary>
      <section aria-label="Nyckeltal" className="grid gap-4 p-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Personer (aktiva)" value={d.employees.total} icon={Users} hint={`Golfshop ${d.employees.golfshop} · Bollplockare ${d.employees.bollplockare} · Admin ${d.employees.admins} (anställningar)`} />
        <StatCard label="Schemalagda idag" value={todayPeople} icon={CalendarClock} hint={`${d.today.length} pass`} />
        <StatCard label="Pågår just nu (enligt schema)" value={ongoing} icon={AlarmClock} hint="Schemabaserat, inte verifierad incheckning" />
        <StatCard label="Genomfört i månaden" value={formatDuration(d.monthTotals.completedMinutes)} icon={Clock} hint="Timanställda · enligt schema, ej godkänd" />
        <StatCard label="Kommande i månaden" value={formatDuration(d.monthTotals.remainingMinutes)} icon={Hourglass} hint="Timanställda · schemalagt, inte genomfört" />
        <StatCard label="Godkända timmar" value={formatDuration(d.approvedMinutes)} icon={UserCheck} hint="Godkänn under Godkänn tid & lön" />
        <StatCard label="Preliminär lönekostnad" value={formatSek(d.monthTotals.estimatedCompensationOre)} icon={CircleDollarSign} hint={d.monthTotals.shiftsMissingRate > 0 ? `${d.monthTotals.shiftsMissingRate} genomförda pass saknar timlön och ingår inte` : "Genomförda pass × timlön, ej godkänd"} />
        <StatCard label="Väntar på bekräftelse" value={d.actions.pendingApprovals} icon={ShieldCheck} hint="Pass som personalen inte bekräftat än" />
        <StatCard label="Passbyten att besluta" value={d.actions.openSwapRequests} icon={Repeat} hint="Kollegan har svarat, väntar på dig" />
        <StatCard
          label="Dagens summa (dagsavslut)"
          value={closingToday ? formatSek(closingToday.dayTotalOre) : "–"}
          icon={Wallet}
          hint={closingToday ? `Inskickat idag (${closingToday.count} st). Se Dagsavslut.` : "Inget dagsavslut inskickat idag än"}
        />
        <StatCard label="Utkast (ej publicerade pass)" value={d.actions.draftShifts} icon={FileEdit} hint="Framtida pass" />
      </section>
      </details>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Personal som arbetar idag</CardTitle>
          <CardDescription>Namn, tid och status för varje pass idag. Statusen följer schemat och är ingen verifierad incheckning.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {d.today.length === 0 ? (
            <EmptyState icon={CalendarClock} title="Ingen är schemalagd idag" />
          ) : (
            <TableWrap className="rounded-none border-0 shadow-none">
              <Table>
                <thead>
                  <tr><Th>Anställd</Th><Th>Arbetskategori</Th><Th>Datum</Th><Th>Schemalagd tid</Th><Th>Status</Th></tr>
                </thead>
                <tbody>
                  {d.today.map((s) => (
                    <tr key={s.id}>
                      <Td className="font-medium"><span className="inline-flex items-center gap-2">{s.employeeName}{s.employeeIsAdmin ? <AdminTag /> : null}</span></Td>
                      <Td><CategoryBadge category={s.category} /></Td>
                      <Td>{formatDateShort(s.startsAt)}</Td>
                      <Td className="tabular-nums">{shiftTime(s)}</Td>
                      <Td><PhaseBadge phase={s.phase} /></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </TableWrap>
          )}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Kommande arbetspass</CardTitle>
          <CardDescription>De närmaste passen i båda grupperna.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {d.upcoming.length === 0 ? (
            <EmptyState icon={CalendarClock} title="Inga kommande pass" />
          ) : (
            <TableWrap className="rounded-none border-0 shadow-none">
              <Table>
                <thead>
                  <tr><Th>Anställd</Th><Th>Arbetskategori</Th><Th>Datum</Th><Th>Tid</Th><Th>Bekräftelse</Th></tr>
                </thead>
                <tbody>
                  {d.upcoming.map((s) => (
                    <tr key={s.id}>
                      <Td className="font-medium"><span className="inline-flex items-center gap-2">{s.employeeName}{s.employeeIsAdmin ? <AdminTag /> : null}</span></Td>
                      <Td><CategoryBadge category={s.category} /></Td>
                      <Td>{formatDateShort(s.startsAt)}</Td>
                      <Td className="tabular-nums">{shiftTime(s)}</Td>
                      <Td><ApprovalBadge status={s.approvalStatus} /></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </TableWrap>
          )}
        </CardContent>
      </Card>

      <Notice tone="info" title="Timmar och lön just nu" className="mt-6">
        Siffrorna bygger på schemat. Godkänd arbetstid, korrigeringar, månadslåsning och löneunderlag finns under Godkänn tid & lön.
        Framtida pass räknas aldrig som genomförda.
      </Notice>
    </>
  );
}
