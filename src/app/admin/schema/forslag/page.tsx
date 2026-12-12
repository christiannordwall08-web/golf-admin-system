import { ArrowLeft, Info } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmSubmitButton } from "@/components/ui/confirm-submit-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { WEEKDAYS_SHORT } from "@/domain/calendar";
import { formatDuration } from "@/domain/money";
import { formatDateLong, formatMonthYear, localToInstant, stockholmYearMonth } from "@/domain/time";
import { requireAdminArea, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { type SuggestParams, type SuggestionView, getScheduleSuggestion, listSuggestionCandidates } from "@/server/services/schedule-suggest";
import { applySuggestionAction } from "./actions";
import { PersonPicker } from "./person-picker";

export const metadata: Metadata = { title: "Schemaförslag" };

const ym = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;

type SP = { kat?: string; m?: string; dagar?: string | string[]; antal?: string; fran?: string; till?: string; roda?: string; go?: string; fel?: string; pers?: string | string[]; perssatt?: string };

function parse(sp: SP, now: Date): SuggestParams {
  const cur = stockholmYearMonth(now);
  const next = cur.month === 12 ? { year: cur.year + 1, month: 1 } : { year: cur.year, month: cur.month + 1 };
  const m = /^(\d{4})-(\d{2})$/.exec(sp.m ?? "");
  const base = m ? { year: Number(m[1]), month: Number(m[2]) } : next;
  const days = (Array.isArray(sp.dagar) ? sp.dagar : sp.dagar ? sp.dagar.split(",") : ["6", "7"]).map(Number).filter((d) => d >= 1 && d <= 7);
  const ball = sp.kat === "bollplockare";
  return {
    ...base,
    category: ball ? "BOLLPLOCKARE" : "GOLFSHOP",
    weekdays: days.length > 0 ? [...new Set(days)].sort() : [6, 7],
    perDay: Math.min(6, Math.max(1, Number(sp.antal) || 2)),
    from: /^\d{2}:\d{2}$/.test(sp.fran ?? "") ? (sp.fran as string) : "11:00",
    to: /^\d{2}:\d{2}$/.test(sp.till ?? "") ? (sp.till as string) : "15:00",
    includeHolidays: sp.roda === "1",
    // Admin kryssar i vilka som ska ingå. Utan val (t.ex. en äldre länk) används de som är markerade under Personal.
    personIds: sp.perssatt === "1" ? (Array.isArray(sp.pers) ? sp.pers : sp.pers ? [sp.pers] : []).filter((x) => /^[a-z0-9]{10,40}$/i.test(x)) : undefined,
  };
}

export default async function SuggestionPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireAdminArea();
  const sp = await searchParams;
  const now = new Date();
  const p = parse(sp, now);
  const cur = stockholmYearMonth(now);
  const months = [0, 1, 2].map((i) => {
    const t = cur.year * 12 + (cur.month - 1) + i;
    return { year: Math.floor(t / 12), month: (t % 12) + 1 };
  });

  const candidates = await listSuggestionCandidates(getDb(), toActor(session), p.category ?? "GOLFSHOP");
  // Förvalt: de Admin valt tidigare, eller alla om ingen är vald än.
  const flagged = candidates.filter((c) => c.included).map((c) => c.id);
  const selected = p.personIds ?? (flagged.length > 0 ? flagged : candidates.map((c) => c.id));

  let view: SuggestionView | null = null;
  let error = sp.fel;
  if (sp.go === "1") {
    try {
      view = await getScheduleSuggestion(getDb(), toActor(session), p, now);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      error = e.message;
    }
  }
  const day = (d: string) => formatDateLong(localToInstant(d, "12:00"));
  const byDate = new Map<string, NonNullable<typeof view>["suggestion"]["assignments"]>();
  for (const a of view?.suggestion.assignments ?? []) byDate.set(a.date, [...(byDate.get(a.date) ?? []), a]);
  const name = new Map((view?.people ?? []).map((x) => [x.personId, x.name]));
  const ball = p.category === "BOLLPLOCKARE";
  const group = ball ? "bollplockarna" : "juniorerna";
  const kat = ball ? "bollplockare" : "golfshop";
  const hidden = { kat, year: p.year, month: p.month, weekdays: p.weekdays.join(","), perDay: p.perDay, from: p.from, to: p.to, holidays: p.includeHolidays ? "1" : "0" };

  return (
    <>
      <Link href={`/admin/schema?kat=${kat}&m=${ym(p.year, p.month)}`} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Schema</Link>
      <PageHeader title="Schemaförslag" description={`Systemet föreslår en rättvis fördelning av ${ball ? "bollplockarnas" : "golfshopens"} pass. Du granskar, och bestämmer själv vad som läggs in.`} />

      <div className="mb-4 flex flex-wrap gap-2" role="navigation" aria-label="Grupp">
        {(["golfshop", "bollplockare"] as const).map((k) => (
          <Link key={k} href={`/admin/schema/forslag?kat=${k}&m=${ym(p.year, p.month)}`} aria-current={kat === k ? "page" : undefined} className={kat === k ? "rounded-full bg-brand-700 px-3.5 py-1.5 text-sm font-medium text-white" : "rounded-full border border-line bg-white px-3.5 py-1.5 text-sm font-medium text-ink-muted hover:bg-brand-50"}>{k === "golfshop" ? "Golfshop" : "Bollplockare"}</Link>
        ))}
      </div>

      <Notice tone="info" title="Så fungerar det" className="mb-6">
        <ul className="mt-1 list-disc pl-5">
          <li>Förslaget gäller bara de {group} du kryssar i här under, alla eller några. Förvalda är de du markerat under <Link href="/admin/personal" className="underline">Personal</Link>, personens profil, Schemaförslag.</li>
          {ball ? <li>Bollplockarnas pass följer rangens öppettider. Dagar då rangen är stängd föreslås inte.</li> : null}
          <li>Det tar hänsyn till deras önskemål, ledighet, pass som redan ligger inne och hur många pass och helger de haft de senaste månaderna.</li>
          <li>Inget skickas, publiceras eller fastställs. Du lägger in förslaget som <b>utkast</b> och kan ändra allt innan du publicerar.</li>
        </ul>
      </Notice>

      {error ? <Notice tone="danger" className="mb-4">{error.slice(0, 300)}</Notice> : null}

      <Card className="mb-6">
        <CardHeader><CardTitle>1. Vad ska bemannas?</CardTitle><CardDescription>Välj vilka {group} som ska ingå, månad och vilka dagar som behöver bemannas.</CardDescription></CardHeader>
        <CardContent>
          <form method="get" className="flex flex-col gap-4">
            <input type="hidden" name="go" value="1" />
            <input type="hidden" name="kat" value={kat} />
            <div className="grid gap-4 sm:grid-cols-4">
              <div>
                <Label htmlFor="m">Månad</Label>
                <select id="m" name="m" defaultValue={ym(p.year, p.month)} className="h-11 w-full rounded-lg border border-line bg-white px-3 text-base shadow-card sm:h-10 sm:text-sm">
                  {months.map((x) => <option key={ym(x.year, x.month)} value={ym(x.year, x.month)}>{formatMonthYear(x.year, x.month)}</option>)}
                </select>
              </div>
              <div>
                <Label htmlFor="antal">Personer per dag</Label>
                <Input id="antal" name="antal" type="number" min={1} max={6} defaultValue={p.perDay} />
              </div>
              {ball ? (
                <p className="self-end pb-2 text-sm text-ink-muted sm:col-span-2">Tiden följer rangens öppettider varje dag.</p>
              ) : (
                <>
                  <div>
                    <Label htmlFor="fran">Från</Label>
                    <Input id="fran" name="fran" type="time" defaultValue={p.from} />
                  </div>
                  <div>
                    <Label htmlFor="till">Till</Label>
                    <Input id="till" name="till" type="time" defaultValue={p.to} />
                  </div>
                </>
              )}
            </div>
            <PersonPicker people={candidates} selected={selected} groupLabel={group} />
            <fieldset>
              <legend className="mb-1 text-sm font-medium">Dagar som ska bemannas</legend>
              <div className="flex flex-wrap gap-2">
                {WEEKDAYS_SHORT.map((label, i) => (
                  <label key={label} className="flex min-h-11 items-center gap-2 rounded-full border border-line bg-white px-4 text-sm has-[:checked]:border-brand-600 has-[:checked]:bg-brand-50">
                    <input type="checkbox" name="dagar" value={i + 1} defaultChecked={p.weekdays.includes(i + 1)} className="size-4 accent-brand-700" />
                    {label}
                  </label>
                ))}
              </div>
              <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" name="roda" value="1" defaultChecked={p.includeHolidays} className="size-4 accent-brand-700" /> Bemanna även röda dagar</label>
            </fieldset>
            <div><Button type="submit">Gör förslag</Button></div>
          </form>
        </CardContent>
      </Card>

      {view ? (
        view.people.length === 0 ? (
          <Notice tone="warning" title="Ingen är vald än">Kryssa i vilka {group} som ska ingå i listan ovan och gör förslaget igen.</Notice>
        ) : (
          <>
            <Card className="mb-6">
              <CardHeader><CardTitle>2. Förslaget för {formatMonthYear(p.year, p.month)}</CardTitle><CardDescription>{view.suggestion.assignments.length} nya pass över {view.dayCount} dagar. Inget är inlagt än.</CardDescription></CardHeader>
              <CardContent className="p-0">
                <TableWrap className="rounded-none border-0 shadow-none">
                  <Table>
                    <thead><tr><Th>Person</Th><Th align="right">Nya pass</Th><Th align="right">Totalt i månaden</Th>{ball ? null : <Th align="right">Timmar (nya)</Th>}<Th align="right">Helgpass</Th><Th>Önskemål</Th></tr></thead>
                    <tbody>
                      {view.people.map((x) => (
                        <tr key={x.personId}>
                          <Td className="font-medium">{x.name}</Td>
                          <Td align="right">{x.added}</Td>
                          <Td align="right">{x.total}</Td>
                          {ball ? null : <Td align="right">{formatDuration(x.addedMinutes)}</Td>}
                          <Td align="right">{x.weekendTotal}</Td>
                          <Td>
                            {x.submitted ? <Badge tone="success">Lämnat</Badge> : <Badge tone="warning">Inte lämnat</Badge>}
                            {x.preferGranted > 0 ? <span className="ml-2 text-xs text-ink-muted">{x.preferGranted} önskad dag</span> : null}
                            {x.wantedShifts !== null ? <span className="ml-2 text-xs text-ink-muted">vill ha {x.wantedShifts}</span> : null}
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </TableWrap>
              </CardContent>
            </Card>

            {view.suggestion.unfilled.length > 0 ? (
              <Notice tone="warning" title="Dagar som inte går att bemanna" className="mb-6">
                <ul className="mt-1 list-disc pl-5">
                  {view.suggestion.unfilled.map((u) => <li key={u.date}><b className="first-letter:uppercase">{day(u.date)}</b>: saknar {u.missing} {u.missing === 1 ? "person" : "personer"}. {u.why}</li>)}
                </ul>
              </Notice>
            ) : null}

            <Card className="mb-6">
              <CardHeader><CardTitle>Dag för dag</CardTitle><CardDescription>Tryck på en dag för att se varför personen föreslås.</CardDescription></CardHeader>
              <CardContent className="p-0">
                <ul className="divide-y divide-line">
                  {[...byDate.entries()].map(([date, list]) => (
                    <li key={date}>
                      <details className="px-5 py-3 text-sm">
                        <summary className="cursor-pointer">
                          <b className="first-letter:uppercase">{day(date)}</b>{view.holidays[date] ? <span className="ml-2 text-xs text-danger-700">{view.holidays[date]}</span> : null}
                          <span className="ml-3 text-ink-muted">{list.map((a) => name.get(a.personId)).join(", ")}</span>
                        </summary>
                        <ul className="mt-2 flex flex-col gap-1 text-ink-muted">
                          {list.map((a) => <li key={a.personId}><b className="text-ink">{name.get(a.personId)}:</b> {a.reasons.join(" · ")}</li>)}
                        </ul>
                      </details>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            {view.suggestion.assignments.length > 0 ? (
              <Card className="border-2 border-brand-200">
                <CardContent className="flex flex-col gap-3 p-5">
                  <p className="flex items-start gap-2 text-sm"><Info className="mt-0.5 size-4 shrink-0 text-brand-700" aria-hidden /> När du lägger in förslaget blir det <b>utkast</b>. Personalen ser ingenting och får ingen notis förrän du själv publicerar schemat.</p>
                  <form action={applySuggestionAction} className="flex flex-wrap items-center gap-3">
                    {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={String(v)} />)}
                    {p.personIds ? <input type="hidden" name="perssatt" value="1" /> : null}
                    {(p.personIds ?? []).map((id) => <input key={id} type="hidden" name="pers" value={id} />)}
                    <ConfirmSubmitButton confirmText={`Lägga in ${view.suggestion.assignments.length} pass som utkast i schemat för ${formatMonthYear(p.year, p.month)}? Inget publiceras.`} pendingText="Lägger in…">
                      Lägg in som utkast
                    </ConfirmSubmitButton>
                    <Link href={`/admin/schema/forslag?kat=${kat}&m=${ym(p.year, p.month)}`} className="text-sm text-ink-muted underline">Börja om</Link>
                  </form>
                </CardContent>
              </Card>
            ) : null}
          </>
        )
      ) : null}
    </>
  );
}
