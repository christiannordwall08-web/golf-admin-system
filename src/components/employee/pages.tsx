import { CalendarDays, CircleDollarSign, Clock, Hourglass, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { MonthNav } from "@/components/layout/month-nav";
import { ApprovalBadge, PhaseBadge } from "@/components/schedule/shift-badges";
import { ScheduleCalendar } from "@/components/schedule/schedule-calendar";
import { buttonVariants } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { parseMonthParam } from "@/domain/calendar";
import { formatDuration, formatSek } from "@/domain/money";
import { CATEGORY_HOME, CATEGORY_LABEL, type WorkCategory } from "@/domain/roles";
import { formatDateLong, formatMonthYear, formatTimeRange, localToInstant } from "@/domain/time";
import { approveAllShiftsAction, approveShiftAction } from "@/app/approve-shift-action";
import { SickButton } from "@/components/employee/sick-button";
import { OvertimeCard } from "@/components/overtime/overtime-card";
import { PresenceCard } from "@/components/presence/presence-card";
import { requireEmployeeArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { type MyMonth, getMyMonth } from "@/server/queries/self";
import { getTeamMonth } from "@/server/queries/team";
import { countOpenShiftsICanTake } from "@/server/services/open-shifts";
import { maybeRegisterScheduledTime } from "@/server/services/payroll";

type SP = Promise<{ m?: string }>;

async function load(category: WorkCategory, searchParams: SP) {
  // Sidan kontrollerar själv inloggningstyp och anställning (en layout körs inte vid varje klientnavigering).
  const { session, employee } = await requireEmployeeArea(category);
  const now = new Date();
  // Golfshopens tid läggs in automatiskt när passet är slut (högst en gång per minut).
  if (category === "GOLFSHOP") await maybeRegisterScheduledTime(getDb(), now);
  const ym = parseMonthParam((await searchParams).m, now);
  const my = await getMyMonth(getDb(), toActor(session), { userId: session.user.id, employeeId: employee.id, ...ym, now });
  return { my, ym, now };
}

const dayLabel = (d: Date) => formatDateLong(d);

function ShiftTable({ my }: { my: MyMonth }) {
  return (
    <TableWrap>
      <Table>
        <thead>
          <tr><Th>Datum</Th><Th>Tid</Th><Th align="right">Timmar</Th><Th>Notering</Th><Th>Bekräftelse</Th><Th>Status</Th></tr>
        </thead>
        <tbody>
          {my.shifts.map((s) => (
            <tr key={s.id}>
              <Td className="first-letter:uppercase">{dayLabel(localToInstant(s.localDate, "12:00"))}</Td>
              <Td className="tabular-nums">{formatTimeRange(s.startsAt, s.endsAt)}</Td>
              <Td align="right">{formatDuration(s.minutes)}</Td>
              <Td className="italic text-ink-muted">{s.note ?? ""}</Td>
              <Td><ApprovalBadge status={s.approvalStatus} /></Td>
              <Td>{s.phase === "UPCOMING" ? <span className="text-ink-muted">Kommande</span> : <PhaseBadge phase={s.phase} />}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </TableWrap>
  );
}

/** Startsida: nästa pass, mina timmar, väntande godkännanden. Bara personens egna uppgifter. */
/** Vittneskontrollen på golfshopens startsida: syns bara en dag man själv jobbar, och bara när någon är incheckad. */
async function GolfshopPresence() {
  const { session } = await requireEmployeeArea("GOLFSHOP");
  return <PresenceCard actor={toActor(session)} />;
}

export async function EmployeeHome({ category, searchParams }: { category: WorkCategory; searchParams: SP }) {
  const { my, ym, now } = await load(category, searchParams);
  const { session } = await requireEmployeeArea(category);
  const openShifts = await countOpenShiftsICanTake(getDb(), toActor(session), category, now);
  const home = CATEGORY_HOME[category];
  const upcoming = my.shifts.filter((s) => s.phase === "UPCOMING" || s.phase === "ONGOING").slice(0, 6);

  return (
    <>
      <PageHeader title={`Hej ${my.firstName}!`} description={`Din personliga panel · ${CATEGORY_LABEL[category]} · ${formatMonthYear(ym.year, ym.month)}`} />
      {category === "GOLFSHOP" ? <GolfshopPresence /> : null}

      {openShifts > 0 ? (
        <Link href={`${home}/lediga-pass`} className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm font-medium text-brand-800">
          <span>{openShifts === 1 ? "1 ledigt pass att ta" : `${openShifts} lediga pass att ta`}</span>
          <span aria-hidden>Visa →</span>
        </Link>
      ) : null}

      <section aria-label="Översikt" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="p-5 sm:col-span-2">
          <p className="text-sm text-ink-muted">Nästa pass</p>
          {my.next ? (
            <>
              <p className="mt-2 text-2xl font-semibold tracking-tight first-letter:uppercase">{dayLabel(localToInstant(my.next.localDate, "12:00"))}</p>
              <p className="mt-1 text-lg tabular-nums">{formatTimeRange(my.next.startsAt, my.next.endsAt)} <span className="text-ink-muted">· {formatDuration(my.next.minutes)}</span></p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <ApprovalBadge status={my.next.approvalStatus} />
                {my.next.phase === "ONGOING" ? <PhaseBadge phase="ONGOING" /> : null}
              </div>
            </>
          ) : (
            <p className="mt-2 text-sm text-ink-muted">Du har inga kommande pass just nu.</p>
          )}
        </Card>
        <StatCard label="Jobbat hittills i månaden" value={formatDuration(my.summary.completedMinutes)} icon={Clock} hint={`${my.summary.completedCount} pass`} />
        <StatCard label="Kvar att jobba i månaden" value={formatDuration(my.summary.remainingMinutes)} icon={Hourglass} hint={`${my.summary.remainingCount} pass`} />
        <StatCard label="Pass att bekräfta" value={my.pendingApprovals} icon={ShieldCheck} hint={my.pendingApprovals > 0 ? "Tryck Mitt schema och bekräfta (gäller alla månader)" : "Inga pass väntar"} />
        {my.estimatedCompensationOre !== null ? (
          <StatCard label="Ungefärlig ersättning hittills" value={formatSek(my.estimatedCompensationOre)} icon={CircleDollarSign} hint="Överslag, bara dina egna pass" />
        ) : null}
      </section>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Mina kommande pass</CardTitle>
          <CardDescription>Resten av månaden.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {upcoming.length === 0 ? (
            <EmptyState icon={CalendarDays} title="Inga fler pass den här månaden" />
          ) : (
            <ul className="divide-y divide-line">
              {upcoming.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm">
                  <span className="min-w-40 font-medium first-letter:uppercase">{dayLabel(localToInstant(s.localDate, "12:00"))}</span>
                  <span className="tabular-nums">{formatTimeRange(s.startsAt, s.endsAt)}</span>
                  <ApprovalBadge status={s.approvalStatus} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <div className="mt-6 flex flex-wrap gap-2">
        <Link href={`${home}/schema`} className={buttonVariants({ variant: "primary" })}>Mitt schema</Link>
        <Link href={`${home}/byten/ny`} className={buttonVariants({ variant: "secondary" })}>Jag kan inte jobba mitt pass</Link>
        <Link href={`${home}/ledighet`} className={buttonVariants({ variant: "secondary" })}>Ansök om ledighet</Link>
        <Link href={`${home}/timmar`} className={buttonVariants({ variant: "secondary" })}>Mina timmar</Link>
      </div>
      <SickButton category={category} />
    </>
  );
}

/** Mitt schema: bara mina egna pass, månad för månad. */
export async function EmployeeSchedule({ category, searchParams }: { category: WorkCategory; searchParams: SP }) {
  const { my, ym, now } = await load(category, searchParams);
  const home = CATEGORY_HOME[category];
  // Publicerade pass som ännu inte är godkända och inte har varit (samma villkor som tjänsten kräver).
  // Alla väntande pass, oavsett vilken månad som visas (annars syns decemberpassen inte när man tittar på november).
  const toApprove = my.pendingShifts;
  return (
    <>
      <PageHeader title="Mitt schema" description={`${CATEGORY_LABEL[category]} · ${formatMonthYear(ym.year, ym.month)}`} actions={<MonthNav basePath={`${home}/schema`} ym={ym} now={now} />} />
      {toApprove.length > 0 ? (
        <Card className="mb-6 border-2 border-warning-200">
          <CardHeader>
            <CardTitle>Du har {toApprove.length} pass att bekräfta</CardTitle>
            <CardDescription>Tryck &quot;Jag kommer&quot; så vet Admin att du kan jobba. Kan du inte? Be en kollega ta passet under Passbyten.</CardDescription>
            {toApprove.length > 1 ? (
              <form action={approveAllShiftsAction} className="mt-2">
                <input type="hidden" name="category" value={category} />
                <SubmitButton size="sm" pendingText="Sparar…">Jag kommer på alla {toApprove.length}</SubmitButton>
              </form>
            ) : null}
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y divide-line">
              {toApprove.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-sm">
                  <span className="min-w-40 font-medium first-letter:uppercase">{dayLabel(localToInstant(s.localDate, "12:00"))}</span>
                  <span className="tabular-nums">{formatTimeRange(s.startsAt, s.endsAt)}</span>
                  <form action={approveShiftAction} className="ml-auto">
                    <input type="hidden" name="shiftId" value={s.id} />
                    <SubmitButton size="sm" pendingText="Sparar…">Jag kommer</SubmitButton>
                  </form>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
      <ScheduleCalendar
        ym={ym}
        now={now}
        emptyText="Du har inga pass den här månaden."
        shifts={my.shifts.map((s) => ({
          id: s.id,
          localDate: s.localDate,
          startsAt: s.startsAt,
          endsAt: s.endsAt,
          minutes: s.minutes,
          category,
          phase: s.phase,
          approvalStatus: s.approvalStatus,
          note: s.note,
        }))}
      />
      <Notice tone="info" className="mt-6">
        Du kan inte flytta pass själv. Vill du byta bort ett pass eller få det ändrat gör du en begäran under Passbyten, och Admin avgör.
      </Notice>
    </>
  );
}

/** Mina timmar: genomförda och kommande pass med summor. Aldrig andras timmar eller löner. */
export async function EmployeeHours({ category, searchParams }: { category: WorkCategory; searchParams: SP }) {
  const { my, ym, now } = await load(category, searchParams);
  const home = CATEGORY_HOME[category];
  return (
    <>
      <PageHeader title="Mina timmar" description={`${CATEGORY_LABEL[category]} · ${formatMonthYear(ym.year, ym.month)}`} actions={<MonthNav basePath={`${home}/timmar`} ym={ym} now={now} />} />
      <section aria-label="Sammanfattning" className="mb-6 grid gap-4 sm:grid-cols-3">
        <StatCard label="Jobbat hittills" value={formatDuration(my.summary.completedMinutes)} icon={Clock} hint="Enligt schemat" />
        <StatCard label="Kvar att jobba" value={formatDuration(my.summary.remainingMinutes)} icon={Hourglass} hint="Resten av månaden" />
        <StatCard label="Godkänt av Admin" value={formatDuration(my.approvedMinutes)} icon={ShieldCheck} hint="Det här får du betalt för" />
      </section>
      {my.estimatedCompensationOre !== null ? (
        <Notice tone="success" title={`Ungefärlig ersättning hittills: ${formatSek(my.estimatedCompensationOre)}`} className="mb-6">
          Det här är ett överslag på dina egna pass. Det du får betalt för är det Admin godkänner.
        </Notice>
      ) : null}
      {my.shifts.length === 0 ? (
        <Card><EmptyState icon={CalendarDays} title="Inga pass den här månaden" /></Card>
      ) : (
        <ShiftTable my={my} />
      )}
      <OvertimeCard category={category} />
      <p className="mt-4 text-xs text-ink-muted">Timmarna bygger på schemat. Admin godkänner tiden varje månad, och bara godkänd tid ger ersättning.</p>
    </>
  );
}

/** Vem jobbar: alla publicerade pass i min grupp, med namn och tid. Mina egna pass är markerade. */
export async function TeamSchedule({ category, searchParams }: { category: WorkCategory; searchParams: SP }) {
  const { session } = await requireEmployeeArea(category);
  const now = new Date();
  const ym = parseMonthParam((await searchParams).m, now);
  const shifts = await getTeamMonth(getDb(), toActor(session), { userId: session.user.id, category, ...ym, now });
  const home = CATEGORY_HOME[category];
  return (
    <>
      <PageHeader title="Vem jobbar" description={`${CATEGORY_LABEL[category]} · ${formatMonthYear(ym.year, ym.month)} · alla publicerade pass`} actions={<MonthNav basePath={`${home}/lag`} ym={ym} now={now} />} />
      <p className="mb-4 text-sm text-ink-muted">Så ser du vem du kan be om ett passbyte. Dina egna pass har en grön ram. Byten gör du under Passbyten.</p>
      <ScheduleCalendar
        ym={ym}
        now={now}
        emptyText="Inga publicerade pass den här månaden."
        collapsePast
        shifts={shifts.map((s) => ({
          id: s.id,
          localDate: s.localDate,
          startsAt: s.startsAt,
          endsAt: s.endsAt,
          minutes: s.minutes,
          category,
          employeeName: s.employeeName,
          phase: s.phase,
          openEnded: s.openEnded,
          note: s.note,
          mine: s.mine,
        }))}
      />
    </>
  );
}
