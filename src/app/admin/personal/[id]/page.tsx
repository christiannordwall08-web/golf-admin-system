import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MonthNav } from "@/components/layout/month-nav";
import { ResetCodeButton } from "@/app/admin/bollplockare/_components/forms";
import { LoginSlipButton } from "@/app/admin/bollplockare/_components/login-slip-button";
import { AdminForm, DetailsForm, PayTypeForm, PayrollNumberForm, RateForm, StatusForm, SuggestionForm, TwoFactorResetForm, WorkplaceForm } from "./_components/manage-forms";
import { ApprovalBadge, CategoryBadge, PhaseBadge } from "@/components/schedule/shift-badges";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { monthParam, parseMonthParam } from "@/domain/calendar";
import { formatDuration, formatSek } from "@/domain/money";
import { CATEGORY_LABEL } from "@/domain/roles";
import { dbDateToString, formatDateLong, formatMonthYear, formatTimeRange, localToInstant, stockholmDateOf } from "@/domain/time";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { getEmployeeProfile, getEmployeeYear } from "@/server/queries/profile";
import { ScheduleCalendar } from "@/components/schedule/schedule-calendar";
import type { YearSummary } from "@/domain/employee-year";

export const metadata: Metadata = { title: "Personalprofil" };

export default async function EmployeeProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ m?: string }>;
}) {
  const session = await requireAdminArea();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const now = new Date();
  const ym = parseMonthParam(sp.m, now);

  let p;
  let year: YearSummary;
  try {
    [p, year] = await Promise.all([
      getEmployeeProfile(getDb(), toActor(session), id, { ...ym, now }),
      getEmployeeYear(getDb(), toActor(session), id, { year: ym.year, now }),
    ]);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }

  // Kommande pass (datum), så att bekräftelsen vid avslut kan säga hur många som släpps efter slutdatum.
  const upcoming = await getDb().shift.findMany({ where: { assignedEmployeeId: p.employeeId, startsAt: { gt: now }, cancelledAt: null, workStatus: { not: "CANCELLED" } }, select: { localDate: true }, orderBy: { startsAt: "asc" }, take: 400 });
  const upcomingDates = upcoming.map((x) => dbDateToString(x.localDate));

  return (
    <>
      <Link href={`/admin/personal?m=${monthParam(ym)}`} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden /> Personal
      </Link>
      <PageHeader
        title={`${p.firstName} ${p.lastName}`.trim()}
        description={`${CATEGORY_LABEL[p.category]} · ${formatMonthYear(ym.year, ym.month)}`}
        actions={<MonthNav basePath={`/admin/personal/${p.employeeId}`} ym={ym} now={now} />}
      />
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <CategoryBadge category={p.category} />
        {p.isAdmin ? <Badge tone="neutral">Administratör</Badge> : null}
        <Badge tone={p.status === "ACTIVE" ? "success" : "neutral"}>{p.status === "ACTIVE" ? "Aktiv" : "Inaktiv"}</Badge>
        {p.otherEmploymentCategories.map((c) => (
          <Badge key={c} tone="neutral">Även anställd: {CATEGORY_LABEL[c]}</Badge>
        ))}
      </div>

      <section aria-label="Sammanfattning" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Timlön idag" value={p.currentHourlyRateOre === null ? (p.hourlyPaid ? "Saknas" : p.fixedSalary ? "Fast lön" : "Ej timlön") : `${formatSek(p.currentHourlyRateOre)}/h`} hint={!p.hourlyPaid ? "Ingår inte i timlön" : undefined} />
        <StatCard label="Genomfört i månaden" value={formatDuration(p.summary.completedMinutes)} hint={p.category === "BOLLPLOCKARE" ? "Registrerad tid (klocka in/ut), godkänd där Admin godkänt" : `${p.summary.completedCount} pass · enligt schema`} />
        <StatCard label="Kommande i månaden" value={formatDuration(p.summary.remainingMinutes)} hint={`${p.summary.remainingCount} pass`} />
        <StatCard label="Preliminär ersättning" value={!p.hourlyPaid && p.currentHourlyRateOre === null ? "–" : formatSek(p.estimatedCompensationOre)} hint={!p.hourlyPaid && p.currentHourlyRateOre === null ? "Ingår inte i timlön" : p.shiftsMissingRate > 0 ? `Timlön saknas för ${p.shiftsMissingRate} genomförda pass` : "Genomförda pass, ej godkänd"} />
      </section>

      <div className="mt-6 grid gap-6 md:grid-cols-2">
          <Card>
            <CardHeader><CardTitle>Lönehistorik</CardTitle><CardDescription>Ändrad lön påverkar aldrig redan arbetade pass.</CardDescription></CardHeader>
            <CardContent>
              {p.rateHistory.length === 0 ? (
                <p className="text-sm text-ink-muted">Ingen timlön är satt.</p>
              ) : (
                <ul className="flex flex-col gap-2 text-sm">
                  {[...p.rateHistory].reverse().map((r) => (
                    <li key={r.id} className="flex items-baseline justify-between gap-3">
                      <span className="font-medium">{formatSek(r.hourlyRateOre)}/h</span>
                      <span className="text-ink-muted tabular-nums">{r.validFrom} → {r.validTo ?? "tills vidare"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Kontaktuppgifter</CardTitle></CardHeader>
            <CardContent className="text-sm">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                <dt className="text-ink-muted">E-post</dt><dd>{p.email ?? "–"}</dd>
                <dt className="text-ink-muted">Telefon</dt><dd>{p.phone ?? "–"}</dd>
                <dt className="text-ink-muted">Anhörig</dt><dd>{p.emergencyContact ? `${p.emergencyContact.name}, ${p.emergencyContact.phone}` : "–"}</dd>
                <dt className="text-ink-muted">Anställd sedan</dt><dd>{p.employmentStartDate ?? "–"}</dd>
                <dt className="text-ink-muted">Inloggning</dt><dd>{p.hasAccount ? "Finns" : "Inget konto än"}</dd>
              </dl>
              {p.hasAccount ? (
                <div className="mt-4 border-t border-line pt-3">
                  <p className="mb-2 text-xs text-ink-muted">Glömd eller röjd kod? En ny kod ersätter den gamla och loggar ut personen överallt.</p>
                  <div className="flex flex-wrap items-start gap-2">
                    <ResetCodeButton employeeId={p.employeeId} name={`${p.firstName} ${p.lastName}`.trim()} />
                    {p.status === "ACTIVE" && p.accountRole !== "ADMIN" ? <LoginSlipButton employeeId={p.employeeId} name={`${p.firstName} ${p.lastName}`.trim()} /> : null}
                  </div>
                  <p className="mt-2 text-xs text-ink-muted">Inloggningslapp: en QR-kod att skriva ut. Personen scannar den och trycker på Logga in. Gäller en gång.</p>
                </div>
              ) : null}
            </CardContent>
          </Card>
      </div>

        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Hantera</CardTitle>
            <CardDescription>Ändringar loggas i revisionsloggen. Inget raderas: historiken finns alltid kvar.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            {p.hourlyPaid ? <RateForm employeeId={p.employeeId} currentRate={p.currentHourlyRateOre === null ? null : `${formatSek(p.currentHourlyRateOre)}/h`} today={stockholmDateOf(now)} /> : null}
            <PayTypeForm employeeId={p.employeeId} pay={p.pay} />
            {p.hourlyPaid ? <PayrollNumberForm employeeId={p.employeeId} value={p.payrollEmployeeNumber} /> : null}
            <DetailsForm employeeId={p.employeeId} hasAccount={p.hasAccount} values={{ firstName: p.firstName, lastName: p.lastName, email: p.email ?? "", phone: p.phone ?? "" }} />
            <WorkplaceForm
              employeeId={p.employeeId}
              hasAccount={p.hasAccount}
              missing={(["GOLFSHOP", "BOLLPLOCKARE"] as const).filter((c) => c !== p.category && !p.otherEmploymentCategories.includes(c)).map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))}
            />
            <AdminForm employeeId={p.employeeId} hasAccount={p.hasAccount} isAdmin={p.accountRole === "ADMIN"} isSelf={p.userId === session.user.id} name={p.firstName} />
            {p.status === "ACTIVE" && !p.isAdmin ? <SuggestionForm employeeId={p.employeeId} name={p.firstName} included={p.inScheduleSuggestions} hasAccount={p.hasAccount} /> : null}
            <TwoFactorResetForm employeeId={p.employeeId} name={p.firstName} enabled={p.twoFactorEnabled} isSelf={p.userId === session.user.id} />
            <StatusForm employeeId={p.employeeId} active={p.status === "ACTIVE"} endDate={p.employmentEndDate} name={p.firstName} isSelf={p.userId === session.user.id} today={stockholmDateOf(now)} upcomingDates={upcomingDates} />
          </CardContent>
        </Card>

        <YearCard year={year} hourlyPaid={p.hourlyPaid} />

        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Kalender {formatMonthYear(ym.year, ym.month)}</CardTitle>
            <CardDescription>Klicka på ett pass för att ändra det. Byt månad uppe till höger.</CardDescription>
          </CardHeader>
          <CardContent>
            <ScheduleCalendar
              ym={ym}
              now={now}
              emptyText="Inga pass den här månaden."
              shiftHref={(shiftId) => `/admin/schema/pass/${shiftId}`}
              shifts={p.shifts.map((s) => ({
                id: s.id,
                localDate: s.localDate,
                startsAt: s.startsAt,
                endsAt: s.endsAt,
                minutes: s.minutes,
                category: p.category,
                phase: s.phase,
                approvalStatus: s.approvalStatus,
                openEnded: s.openEnded,
                note: s.note,
              }))}
            />
          </CardContent>
        </Card>

        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Pass i {formatMonthYear(ym.year, ym.month)} som lista</CardTitle>
            <CardDescription>Varje pass med timlön och preliminär ersättning (bara genomförda pass).</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {p.shifts.length === 0 ? (
              <EmptyState title="Inga pass den här månaden" />
            ) : (
              <TableWrap className="rounded-none border-0 shadow-none">
                <Table>
                  <thead>
                    <tr><Th>Datum</Th><Th>Tid</Th><Th align="right">Timmar</Th><Th>Notering</Th><Th align="right">Timlön</Th><Th align="right">Prel. ersättning</Th><Th>Status</Th></tr>
                  </thead>
                  <tbody>
                    {p.shifts.map((s) => (
                      <tr key={s.id}>
                        <Td className="first-letter:uppercase">{formatDateLong(localToInstant(s.localDate, "12:00"))}</Td>
                        <Td className="tabular-nums">{formatTimeRange(s.startsAt, s.endsAt)}</Td>
                        <Td align="right">{formatDuration(s.minutes)}</Td>
                        <Td className="italic text-ink-muted">{s.note ?? ""}</Td>
                        <Td align="right">{s.hourlyRateOre === null ? "–" : formatSek(s.hourlyRateOre)}</Td>
                        <Td align="right">{s.estimatedCompensationOre === null ? "–" : formatSek(s.estimatedCompensationOre)}</Td>
                        <Td>
                          <span className="flex flex-wrap gap-1">
                            <ApprovalBadge status={s.approvalStatus} />
                            {s.openEnded ? (
                              // Bollplockarpass har ingen schemalagd sluttid: det som räknas är incheckningen.
                              s.workedMinutes !== null ? <Badge tone="info">Registrerad tid</Badge> : s.phase === "COMPLETED" ? <Badge tone="warning">Ingen incheckning</Badge> : s.phase !== "UPCOMING" ? <PhaseBadge phase={s.phase} /> : null
                            ) : s.phase !== "UPCOMING" ? (
                              <PhaseBadge phase={s.phase} />
                            ) : null}
                          </span>
                        </Td>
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

const MONTH_SHORT = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];

/** Året i siffror: totalt och en stapel per månad (godkända timmar). Bara godkänd tid ger ersättning. */
function YearCard({ year, hourlyPaid }: { year: YearSummary; hourlyPaid: boolean }) {
  const max = Math.max(...year.months.map((m) => m.approvedMinutes), 1);
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Hittills {year.year}</CardTitle>
        <CardDescription>Godkänd tid och ersättning enligt timlönen som gällde varje dag. Preliminär tid räknas inte.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label="Genomförda pass" value={String(year.shiftsDone)} hint={`${year.shiftsUpcoming} kommande`} />
          <StatCard label="Godkänd tid" value={formatDuration(year.approvedMinutes)} />
          <StatCard
            label="Godkänd ersättning"
            value={hourlyPaid ? formatSek(year.compensationOre) : "–"}
            hint={!hourlyPaid ? "Ingår inte i timlön" : year.entriesMissingRate > 0 ? `Timlön saknas för ${year.entriesMissingRate} dagar` : "Före skatt, utan semesterersättning"}
          />
          <StatCard label="Inställda / frånvaro" value={`${year.shiftsCancelled} / ${year.shiftsAbsent}`} />
        </div>
        <figure>
          <figcaption className="mb-2 text-sm font-medium">Godkända timmar per månad</figcaption>
          <ul className="grid gap-1.5">
            {year.months.map((m) => (
              <li key={m.month} className="grid grid-cols-[2.5rem_minmax(0,1fr)_4.5rem] items-center gap-3 text-sm">
                <span className="text-ink-muted">{MONTH_SHORT[m.month - 1]}</span>
                <span className="h-3 overflow-hidden rounded-full bg-stone-100" aria-hidden>
                  <span className="block h-full rounded-full bg-brand-600" style={{ width: `${(m.approvedMinutes / max) * 100}%` }} />
                </span>
                <span className="text-right tabular-nums whitespace-nowrap">{m.approvedMinutes ? formatDuration(m.approvedMinutes) : "–"}</span>
              </li>
            ))}
          </ul>
        </figure>
      </CardContent>
    </Card>
  );
}
