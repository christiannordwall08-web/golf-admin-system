import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { MonthNav } from "@/components/layout/month-nav";
import { PlannerProvider } from "@/components/schedule/planner";
import { CategoryLegend, ScheduleCalendar } from "@/components/schedule/schedule-calendar";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmSubmitButton } from "@/components/ui/confirm-submit-button";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { flashErrorText } from "@/domain/flash";
import { monthParam, parseMonthParam } from "@/domain/calendar";
import { DEFAULT_SHIFT_TIMES } from "@/domain/shifts";
import { summarizeShifts } from "@/domain/hours";
import { formatDuration } from "@/domain/money";
import { CATEGORY_LABEL, type WorkCategory } from "@/domain/roles";
import { formatMonthYear, stockholmDateOf, stockholmYearMonth } from "@/domain/time";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { getScheduleMonth } from "@/server/queries/schedule";
import { listSchedulableEmployees } from "@/server/queries/shift-edit";
import { getAvailabilityForAdmin } from "@/server/services/availability";
import { getPublishDue, getScheduleFlow } from "@/server/services/schedule-flow";
import { publishShiftsAction } from "./actions";
import { SCHEDULE_FLOW_ERRORS } from "./errors";
import { AvailabilityOverview } from "./availability-overview";
import { ScheduleFlowCard } from "./schedule-flow-card";

export const metadata: Metadata = { title: "Schema" };

const CATEGORY_PARAM: Record<string, WorkCategory> = { golfshop: "GOLFSHOP", bollplockare: "BOLLPLOCKARE" };
const FLASH: Record<string, string> = {
  skapat: "Passet skapades.",
  andrat: "Passet ändrades.",
  installt: "Passet ställdes in. Det raderas aldrig och kan återställas.",
  aterstallt: "Passet återställdes.",
};

export default async function AdminSchedulePage({
  searchParams,
}: {
  searchParams: Promise<{ kat?: string; m?: string; sparat?: string; publicerat?: string; flode?: string; flodefel?: string; forslag?: string; hoppade?: string }>;
}) {
  const session = await requireAdminArea();
  const sp = await searchParams;
  const now = new Date();
  const ym = parseMonthParam(sp.m, now);
  const kat = sp.kat && CATEGORY_PARAM[sp.kat] ? sp.kat : undefined;
  const category = kat ? CATEGORY_PARAM[kat] : null;
  const flash = sp.sparat ? FLASH[sp.sparat] : undefined;
  const flowError = flashErrorText(sp.flodefel, SCHEDULE_FLOW_ERRORS);
  const publishedCount = sp.publicerat !== undefined && /^\d{1,5}$/.test(sp.publicerat) ? Number(sp.publicerat) : undefined;

  const actor = toActor(session);
  const [shifts, schedulable, flows, publishDue, availability] = await Promise.all([
    getScheduleMonth(getDb(), actor, { ...ym, category, now }),
    listSchedulableEmployees(getDb(), actor),
    Promise.all((category ? [category] : (["GOLFSHOP", "BOLLPLOCKARE"] as const)).map((c) => getScheduleFlow(getDb(), actor, { category: c, ...ym, now }))),
    getPublishDue(getDb(), now),
    Promise.all((category ? [category] : (["GOLFSHOP", "BOLLPLOCKARE"] as const)).map(async (c) => ({ category: c, rows: await getAvailabilityForAdmin(getDb(), actor, { category: c, ...ym }) }))),
  ]);
  // Läget visas för grupper som har något schema den här månaden. En tom grupp är inget att fatta beslut om.
  const visibleFlows = flows.filter((f) => f.status !== "EMPTY");
  // Namnen som kan dras till en dag: aktiva anställda i den visade gruppen. Administratörerna läggs in med "Nytt pass".
  const plannable = schedulable.filter((e) => !e.isAdmin && (!category || e.category === category));
  const summary = summarizeShifts(
    shifts.map((s) => ({ id: s.id, startsAt: s.startsAt, endsAt: s.endsAt, localDate: s.localDate, workStatus: s.workStatus, openEnded: s.openEnded })), // bollplockare saknar fast sluttid: deras tid är den registrerade, inte passets fönster
    now,
  );
  // Inställda pass räknas inte som pass eller personer i statistiken (de ligger kvar i kalendern som historik).
  const counted = shifts.filter((s) => s.workStatus !== "CANCELLED");
  const people = new Set(counted.map((s) => s.employeeId)).size;

  // Utkast (ej inställda) per grupp i den visade månaden. Personalen ser dem först när de publicerats.
  const drafts = (["GOLFSHOP", "BOLLPLOCKARE"] as const)
    .map((c) => ({ category: c, count: shifts.filter((s) => s.category === c && s.publicationStatus === "DRAFT" && s.workStatus !== "CANCELLED").length }))
    .filter((d) => d.count > 0);

  const current = stockholmYearMonth(now);
  const isCurrent = current.year === ym.year && current.month === ym.month;
  const defaultDate = isCurrent ? stockholmDateOf(now) : `${monthParam(ym)}-01`;
  const katQs = kat ? `&kat=${kat}` : "";

  const tab = (key: string | undefined, label: string) => {
    const qs = new URLSearchParams();
    if (key) qs.set("kat", key);
    qs.set("m", monthParam(ym));
    const active = kat === key;
    return (
      <Link
        key={label}
        href={`/admin/schema?${qs}`}
        aria-current={active ? "page" : undefined}
        className={active ? "inline-flex items-center max-lg:min-h-11 rounded-full bg-brand-700 px-3.5 py-1.5 text-sm font-medium text-white" : "inline-flex items-center max-lg:min-h-11 rounded-full border border-line bg-white px-3.5 py-1.5 text-sm font-medium text-ink-muted hover:bg-brand-50"}
      >
        {label}
      </Link>
    );
  };

  return (
    <>
      <PageHeader
        title="Schema"
        description={`${category ? (category === "GOLFSHOP" ? "Golfshop" : "Bollplockare") : "Samlat schema · Golfshop och Bollplockare"} · ${formatMonthYear(ym.year, ym.month)}`}
        actions={
          <>
            <MonthNav basePath="/admin/schema" params={{ kat }} ym={ym} now={now} />
            <Link href="/admin/schema/kopiera" className={buttonVariants({ variant: "secondary" })}>Kopiera schema</Link>
            <Link href={`/admin/schema/forslag?m=${monthParam(ym)}${kat === "bollplockare" ? "&kat=bollplockare" : ""}`} className={buttonVariants({ variant: "secondary" })}>Schemaförslag</Link>
            <Link href={`/admin/schema/nytt?datum=${defaultDate}${katQs}`} className={buttonVariants({ variant: "primary" })}>
              <Plus className="size-4" aria-hidden />
              Nytt pass
            </Link>
          </>
        }
      />

      {flash ? <Notice tone="success" className="mb-4">{flash}</Notice> : null}
      {publishedCount !== undefined ? (
        <Notice tone={publishedCount > 0 ? "success" : "info"} className="mb-4">
          {publishedCount > 0 ? `${publishedCount} pass publicerades och syns nu för personalen.` : "Det fanns inga utkast att publicera."}
        </Notice>
      ) : null}

      {sp.forslag !== undefined && /^\d{1,4}$/.test(sp.forslag) ? (
        <Notice tone="success" className="mb-4">
          {sp.forslag} pass lades in som utkast från förslaget. Granska dem nedan och publicera när du är nöjd.
          {sp.hoppade && sp.hoppade !== "0" && /^\d{1,4}$/.test(sp.hoppade) ? ` ${sp.hoppade} gick inte att lägga in och hoppades över.` : ""}
        </Notice>
      ) : null}
      {sp.flode ? <Notice tone="success" className="mb-4">{sp.flode.slice(0, 300)}</Notice> : null}
      {flowError ? <Notice tone="danger" className="mb-4">{flowError}</Notice> : null}
      {publishDue.map((d) => (
        <Notice key={`${d.category}${d.month}`} tone={d.stage === "LATE" ? "warning" : "info"} title={d.stage === "LATE" ? "Schemat är försenat" : "Dags att skicka ut nästa månads schema"} className="mb-4">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span>{d.label} har inte skickats ut. Det brukar gå ut omkring den 15:e så att personalen hinner svara.</span>
            {d.year !== ym.year || d.month !== ym.month ? (
              <Link href={`/admin/schema?kat=${d.category === "GOLFSHOP" ? "golfshop" : "bollplockare"}&m=${d.year}-${String(d.month).padStart(2, "0")}`} className={buttonVariants({ variant: "primary", size: "sm" })}>Öppna {formatMonthYear(d.year, d.month)}</Link>
            ) : null}
          </span>
        </Notice>
      ))}
      {visibleFlows.map((f) => <ScheduleFlowCard key={f.category} flow={f} />)}
      {availability.map((a) => <AvailabilityOverview key={a.category} category={a.category} year={ym.year} month={ym.month} rows={a.rows} />)}

      {drafts.length > 0 ? (
        <Card className="mb-6 border-warning-200 bg-warning-50/60">
          <CardContent className="flex flex-col gap-3 p-4">
            <p className="text-sm font-medium text-warning-700">Utkast som personalen ännu inte ser</p>
            {drafts.map((d) => (
              <form key={d.category} action={publishShiftsAction} className="flex flex-wrap items-center justify-between gap-3">
                <input type="hidden" name="category" value={d.category} />
                <input type="hidden" name="year" value={ym.year} />
                <input type="hidden" name="month" value={ym.month} />
                <span className="text-sm">
                  <b>{CATEGORY_LABEL[d.category]}</b>: {d.count} {d.count === 1 ? "pass" : "pass"} i {formatMonthYear(ym.year, ym.month)} är inlagda men inte publicerade. Personalen ser dem inte än.
                </span>
                <ConfirmSubmitButton
                  size="sm"
                  confirmText={`Publicera ALLA ${d.count} utkast i ${CATEGORY_LABEL[d.category]} för ${formatMonthYear(ym.year, ym.month)}? Personalen ser dem direkt och får en notis.`}
                  pendingText="Publicerar…"
                >
                  Publicera alla {d.count} utkast
                </ConfirmSubmitButton>
              </form>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2" role="navigation" aria-label="Välj schema">
          {tab(undefined, "Samlat")}
          {tab("golfshop", "Golfshop")}
          {tab("bollplockare", "Bollplockare")}
        </div>
        <CategoryLegend />
      </div>

      <section aria-label="Sammanfattning" className="mb-6 grid gap-4 sm:grid-cols-3">
        <StatCard label="Pass" value={counted.length} hint={`${people} ${people === 1 ? "person" : "personer"}`} />
        <StatCard label="Genomfört (enligt schema)" value={formatDuration(summary.completedMinutes)} />
        <StatCard label="Kommande" value={formatDuration(summary.remainingMinutes)} />
      </section>

      <PlannerProvider
        people={plannable.map((e) => ({ id: e.id, name: e.name, category: e.category }))}
        defaultLabel={`${DEFAULT_SHIFT_TIMES.from.replace(":", ".")}–${DEFAULT_SHIFT_TIMES.to.replace(":", ".")}`}
      >
      <ScheduleCalendar
        plannable
        ym={ym}
        now={now}
        showCategory={!category}
        shiftHref={(id) => `/admin/schema/pass/${id}`}
        newShiftHref={(date) => `/admin/schema/nytt?datum=${date}${katQs}`}
        shifts={shifts.map((s) => ({
          id: s.id,
          localDate: s.localDate,
          startsAt: s.startsAt,
          endsAt: s.endsAt,
          minutes: s.minutes,
          category: s.category,
          employeeName: s.employeeName,
          employeeIsAdmin: s.employeeIsAdmin,
          originalEmployeeName: s.originalEmployeeName,
          phase: s.phase,
          approvalStatus: s.approvalStatus,
          publicationStatus: s.publicationStatus,
          openEnded: s.openEnded,
          note: s.note,
          version: s.version,
        }))}
      />
      </PlannerProvider>

      <Notice tone="info" title="Så fungerar schemat" className="mt-6">
        Dra ett namn till en dag för att lägga in ett pass ({DEFAULT_SHIFT_TIMES.from.replace(":", ".")}–{DEFAULT_SHIFT_TIMES.to.replace(":", ".")}). Klicka på ett pass för att ändra det, på × för att ta bort det, eller på + i en dag för ett pass med egna tider. Nya pass är <b>utkast</b> tills du publicerar dem.
        Pass raderas aldrig: ett inställt pass finns kvar i historiken. Du kan kopiera en vecka eller månad framåt med Kopiera schema, och personalen får en notis när du publicerar.
      </Notice>
    </>
  );
}
