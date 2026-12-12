"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useActionState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";
import type { MonthProgress } from "@/domain/payroll-month";
import { cn } from "@/lib/utils";
import { type MonthState, addMissingTimeAction, approveCleanAction, lockMonthAction, reopenMonthAction } from "../actions";

function Result({ state }: { state: MonthState }) {
  if (state.error) return <Notice tone="danger">{state.error}</Notice>;
  if (state.ok) return <Notice tone="success">{state.ok}</Notice>;
  return null;
}

/** En rad i checklistan: en cirkel (bock när det är klart), rubrik, en mening och eventuellt en knapp. */
function Step({ n, done, title, children, action }: { n: number; done: boolean; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <li className="flex gap-4 rounded-xl border border-line bg-white p-4">
      <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold", done ? "bg-brand-700 text-white" : "bg-stone-100 text-ink-muted")} aria-hidden>
        {done ? <Check className="size-4" /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-ink">
          {title}
          <span className="sr-only">{done ? " (klart)" : " (inte klart)"}</span>
        </p>
        <div className="mt-0.5 text-sm text-ink-muted">{children}</div>
        {action ? <div className="mt-3 flex flex-wrap items-center gap-3">{action}</div> : null}
      </div>
    </li>
  );
}

/** Ett pass som saknar tid, serialiserat till texter så att det kan skickas till klientkomponenten. */
export type MissingShiftView = { shiftId: string; name: string; group: string; dateLabel: string; plannedStart: string; plannedEnd: string };

/** En rad för ett pass utan tid: start, slut och EN knapp. Bockar Admin "Jobbade inte" ignoreras klockslagen. */
function MissingRow({ m }: { m: MissingShiftView }) {
  const [state, action] = useActionState<MonthState, FormData>(addMissingTimeAction, {});
  return (
    <li className="rounded-lg border border-warning-200 bg-white p-3">
      <form action={action} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="shiftId" value={m.shiftId} />
        <div className="min-w-48 flex-1">
          <p className="text-sm font-semibold text-ink">{m.name}</p>
          <p className="text-xs text-ink-muted">{m.group} · {m.dateLabel} · planerat {m.plannedStart}–{m.plannedEnd}</p>
        </div>
        <div><label htmlFor={`s-${m.shiftId}`} className="mb-1 block text-xs font-medium">Start</label><Input id={`s-${m.shiftId}`} name="startTime" type="time" defaultValue={m.plannedStart} className="w-28" /></div>
        <div><label htmlFor={`e-${m.shiftId}`} className="mb-1 block text-xs font-medium">Slut</label><Input id={`e-${m.shiftId}`} name="endTime" type="time" defaultValue={m.plannedEnd} className="w-28" /></div>
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="didNotWork" className="size-4" /> Jobbade inte</label>
        <SubmitButton size="sm" variant="secondary" pendingText="Sparar…">Godkänn</SubmitButton>
      </form>
      {state.error ? <p role="alert" className="mt-2 text-sm text-danger-700">{state.error}</p> : null}
      {state.ok ? <p className="mt-2 text-sm text-brand-800">{state.ok}</p> : null}
    </li>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Månadens arbetstid i tre steg som alla förstår: 1) tiden läggs in av sig själv, 2) du godkänner, 3) du låser månaden.
 * Knappar visas bara när de går att använda, och varje steg säger vad som händer. En låst månad kan öppnas igen med anledning.
 */
export function MonthPanel({ month, progress, reviewHref, missing = [] }: { month: string; progress: MonthProgress; reviewHref: string; missing?: MissingShiftView[] }) {
  const [app, appAction] = useActionState<MonthState, FormData>(approveCleanAction, {});
  const [lock, lockAction] = useActionState<MonthState, FormData>(lockMonthAction, {});
  const [reopen, reopenAction] = useActionState<MonthState, FormData>(reopenMonthAction, {});
  const p = progress;

  if (p.locked) {
    return (
      <form action={reopenAction} className="flex flex-col gap-3">
        <input type="hidden" name="m" value={month} />
        <Result state={reopen} />
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <label htmlFor="reason" className="mb-1 block text-sm font-medium">Anledning att öppna månaden igen</label>
            <Input id="reason" name="reason" required minLength={5} maxLength={300} autoComplete="off" />
          </div>
          <SubmitButton variant="secondary" pendingText="Öppnar…">Öppna månaden igen</SubmitButton>
        </div>
      </form>
    );
  }

  const approveDone = p.toApprove === 0 && p.needsReview === 0 && p.ongoing === 0 && p.total > 0;
  const readyToLock = p.step === "LOCK";

  return (
    <div className="flex flex-col gap-3">
      <Result state={app} />
      <Result state={lock} />
      {p.missingTime > 0 ? (
        <Notice tone="warning" title={`${plural(p.missingTime, "pass saknar", "pass saknar")} tid`}>
          <p>Personen har inget inchecknat eller registrerat för passen nedan, så ingen tid och ingen lön kommer med. Ange tiden och tryck Godkänn, eller bocka i att personen inte jobbade. Månaden kan inte stängas förrän alla pass har fått ett svar.</p>
          <ul className="mt-3 flex flex-col gap-2">
            {missing.map((m) => <MissingRow key={m.shiftId} m={m} />)}
          </ul>
          {p.missingTime > missing.length ? <p className="mt-2 text-xs">Visar de första {missing.length}. Resten kommer när du har svarat på dessa.</p> : null}
        </Notice>
      ) : null}
      <ol className="flex flex-col gap-3">
        <Step n={1} done title="Timmarna läggs in av sig själva">
          {p.total === 0 ? (
            <>Inga pass är inlagda för den här månaden än. Golfshopens timmar kommer in när passet är slut, och bollplockarnas när de checkar ut.</>
          ) : (
            <>
              {plural(p.golfshop, "golfshop-pass", "golfshop-pass")} och {plural(p.bollplockare, "bollplockar-pass", "bollplockar-pass")} är inlagda. Golfshopens timmar kommer in när passet är slut, och bollplockarnas när de checkar ut. Du behöver inte göra något här.
            </>
          )}
        </Step>

        <Step
          n={2}
          done={approveDone}
          title="Godkänn tiderna"
          action={
            <>
              {p.toApprove > 0 ? (
                <form action={appAction}>
                  <input type="hidden" name="m" value={month} />
                  <SubmitButton pendingText="Godkänner…">Godkänn de {p.toApprove} som ser rätt ut</SubmitButton>
                </form>
              ) : null}
              {p.needsReview > 0 ? (
                <Link href={reviewHref} className={buttonVariants({ variant: p.toApprove > 0 ? "secondary" : "primary" })}>Granska de {p.needsReview} som behöver dig</Link>
              ) : null}
            </>
          }
        >
          {p.total === 0 ? (
            <>Det finns inget att godkänna än.</>
          ) : approveDone ? (
            <>Alla {p.done} tider är godkända. Bara godkänd tid ger ersättning.</>
          ) : (
            <>
              {p.done} av {p.total} tider är godkända. Bara godkänd tid ger ersättning.
              {p.toApprove > 0 ? <> {plural(p.toApprove, "tid ser", "tider ser")} rätt ut och kan godkännas direkt.</> : null}
              {p.needsReview > 0 ? <> {plural(p.needsReview, "tid behöver", "tider behöver")} du titta på själv, till exempel för att något saknas eller ser ovanligt ut.</> : null}
              {p.ongoing > 0 ? <> {plural(p.ongoing, "pass pågår", "pass pågår")} fortfarande.</> : null}
              {p.missingTime > 0 ? <> {plural(p.missingTime, "pass saknar", "pass saknar")} tid (se ovan).</> : null}
            </>
          )}
        </Step>

        <Step
          n={3}
          done={false}
          title="Lås månaden"
          action={
            readyToLock ? (
              <form action={lockAction}>
                <input type="hidden" name="m" value={month} />
                <Button
                  type="submit"
                  onClick={(e) => {
                    if (!window.confirm("Låsa månaden? Efter det går inga tider att ändra. Fel rättar du sedan med en justering, eller genom att öppna månaden igen.")) e.preventDefault();
                  }}
                >
                  Lås månaden
                </Button>
              </form>
            ) : null
          }
        >
          {readyToLock
            ? "Allt är godkänt och månaden är slut. När du låser går det inte att ändra några tider, och du kan ladda ner underlaget till lönesystemet."
            : p.missingTime > 0
              ? "Det går att göra när alla pass har en tid eller är markerade som att personen inte jobbade, och alla tider är godkända."
              : !p.monthEnded
                ? "Det går att göra när månaden är slut och alla tider är godkända."
                : "Det går att göra när alla tider är godkända."}
        </Step>
      </ol>
    </div>
  );
}
