"use client";

import { AlertTriangle, CheckCircle2, Clock, LogOut, MapPin, Play, ShieldAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import type { PanelSnapshot, PanelState } from "@/modules/bollplockare/server/panel";
import { type SampleInput, clockInAction, clockOutAction } from "../actions";
import { TONE_CLASS, formatHms, formatMinutes, hhmm } from "./gps-labels";
import { GpsSimulator, type Scenario, type SimPoints } from "./gps-simulator";

/** En mätning från webbläsarens GPS (eller en simulerad i förhandsvisningen). Läses EN gång när man trycker på knappen. */
async function readSample(scenario: Scenario, sim: SimPoints | null): Promise<SampleInput> {
  if (scenario !== "REAL" && sim) {
    const now = Date.now();
    switch (scenario) {
      case "INSIDE": return { kind: "position", lat: sim.inside[0], lng: sim.inside[1], accuracyM: 6, fixAtMs: now };
      case "MARGIN": return { kind: "position", lat: sim.margin[0], lng: sim.margin[1], accuracyM: 6, fixAtMs: now };
      case "OUTSIDE": return { kind: "position", lat: sim.outside[0], lng: sim.outside[1], accuracyM: 6, fixAtMs: now };
      case "BAD_ACCURACY": return { kind: "position", lat: sim.inside[0], lng: sim.inside[1], accuracyM: 300, fixAtMs: now };
      case "STALE": return { kind: "position", lat: sim.inside[0], lng: sim.inside[1], accuracyM: 6, fixAtMs: now - 10 * 60_000 };
      case "NO_SIGNAL": return { kind: "problem", problem: "UNAVAILABLE" };
      case "DENIED": return { kind: "problem", problem: "DENIED" };
    }
  }
  if (typeof navigator === "undefined" || !navigator.geolocation) return { kind: "problem", problem: "UNAVAILABLE" };
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ kind: "position", lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: p.coords.accuracy, fixAtMs: p.timestamp }),
      (e) => resolve({ kind: "problem", problem: e.code === 1 ? "DENIED" : e.code === 3 ? "TIMEOUT" : "UNAVAILABLE" }),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
    );
  });
}

/** Gemensam klocka som tickar två gånger per sekund (för timer och nedräkning). Ren extern store, inga timers i renderingen. */
let clockNow = 0;
let clockTimer: ReturnType<typeof setInterval> | undefined;
const clockListeners = new Set<() => void>();
function subscribeClock(cb: () => void) {
  clockListeners.add(cb);
  if (!clockTimer) {
    clockNow = Date.now();
    clockTimer = setInterval(() => {
      clockNow = Date.now();
      clockListeners.forEach((l) => l());
    }, 500);
  }
  return () => {
    clockListeners.delete(cb);
    if (clockListeners.size === 0 && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}

/** Vald simulering (endast förhandsvisning) lagras i sessionStorage utan att ge hydreringsskillnad (servern renderar alltid "REAL"). */
const SIM_KEY = "golf_sim_scenario";
let simMemory: Scenario = "REAL";
const simListeners = new Set<() => void>();
const subscribeSim = (cb: () => void) => {
  simListeners.add(cb);
  return () => void simListeners.delete(cb);
};
function getSim(): Scenario {
  try {
    return (sessionStorage.getItem(SIM_KEY) as Scenario | null) ?? simMemory;
  } catch {
    return simMemory;
  }
}
function setSim(s: Scenario) {
  simMemory = s;
  try {
    sessionStorage.setItem(SIM_KEY, s);
  } catch {
    /* sessionStorage kan saknas (privat läge) */
  }
  simListeners.forEach((l) => l());
}

const subscribeOnline = (cb: () => void) => {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
};

type Pending = "in" | "out" | null;
type Failure = { code: string; message: string };
type Finished = { totalMinutes: number; registeredMinutes: number; startedAt: string; endedAt: string; needsReview: boolean; reviewReasons: string[] };

/** Koder som vid utcheckning betyder "du är inte på plats": då visas formuläret "När slutade du?". */
const AWAY_CODES = new Set(["END_TIME_REQUIRED", "INVALID_END_TIME", "NOTE_REQUIRED"]);

/** Remountas av sidan vid varje serveruppdatering (key), så att panelen alltid startar från serverns läge. */
export function ClockPanel({ initial, simulation }: { initial: PanelState; simulation: SimPoints | null }) {
  return <ClockPanelInner key={initial.serverNow} initial={initial} simulation={simulation} />;
}

function ClockPanelInner({ initial, simulation }: { initial: PanelState; simulation: SimPoints | null }) {
  const router = useRouter();
  const state = initial;
  // Läget vid mottagandet (serverns tid + klientens klocka då). Timern räknas därifrån, så klientens klocka aldrig jämförs mot serverns.
  const [base] = useState<{ snap: PanelSnapshot | null; at: number }>(() => ({ snap: initial.active, at: Date.now() }));
  const [countdownBase] = useState(() => ({ seconds: initial.availability.secondsUntil ?? 0, at: Date.now() }));
  const scenario = useSyncExternalStore(subscribeSim, getSim, () => "REAL" as Scenario);
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [confirmOut, setConfirmOut] = useState(false);
  const [awayForm, setAwayForm] = useState<{ time: string; note: string } | null>(null);
  const [summary, setSummary] = useState<Finished | null>(null);
  const nowMs = useSyncExternalStore(subscribeClock, () => clockNow, () => 0);
  const scenarioRef = useRef(scenario);
  useEffect(() => {
    scenarioRef.current = scenario;
  }, [scenario]);

  const active = base.snap;
  const elapsed = nowMs ? (nowMs - base.at) / 1000 : 0;
  const workedNow = active ? active.workedSeconds + elapsed : 0;
  const secondsUntilOpen = Math.max(0, countdownBase.seconds - (nowMs ? (nowMs - countdownBase.at) / 1000 : 0));

  // Nedräkningen når noll: hämta nytt läge så att "Checka in" aktiveras.
  const needsRefresh = state.availability.status === "TOO_EARLY" && nowMs > 0 && secondsUntilOpen <= 0;
  useEffect(() => {
    if (needsRefresh) router.refresh();
  }, [needsRefresh, router]);

  async function doClockIn() {
    setPending("in");
    setError(null);
    try {
      const sample = await readSample(scenarioRef.current, simulation);
      const r = await clockInAction(sample);
      if (r.ok) router.refresh();
      else setError({ code: r.code, message: r.message });
    } catch {
      setError({ code: "NETWORK", message: "Ingen internetuppkoppling. Försök igen när du är online." });
    } finally {
      setPending(null);
    }
  }

  /** Checka ut. Utan `away` kontrolleras positionen; är du inte på plats frågar servern när du slutade. */
  async function doClockOut(away?: { endedAtTime: string; note: string }) {
    setPending("out");
    setError(null);
    try {
      const sample = await readSample(scenarioRef.current, simulation);
      const r = await clockOutAction(sample, away);
      if (r.ok && r.finished) {
        setSummary(r.finished);
        setConfirmOut(false);
        setAwayForm(null);
        router.refresh();
      } else if (!r.ok) {
        if (AWAY_CODES.has(r.code)) {
          setAwayForm((f) => f ?? { time: "", note: "" });
          setConfirmOut(false);
        }
        setError({ code: r.code, message: r.message });
        if (r.code === "NOT_ACTIVE") router.refresh();
      }
    } catch {
      setError({ code: "NETWORK", message: "Ingen internetuppkoppling. Din tid sparas först när du checkat ut. Försök igen när du är online." });
    } finally {
      setPending(null);
    }
  }

  // ------------------------------------------------------------------------------------------------------------------
  // Visning
  // ------------------------------------------------------------------------------------------------------------------
  const sim = simulation ? <GpsSimulator scenario={scenario} onChange={setSim} /> : null;
  const shift = state.shift;
  const dayLine = shift ? (
    <p className="text-sm text-ink-muted">
      Rangen stänger <b className="text-ink">{shift.closeTime?.replace(":", ".") ?? "–"}</b>
      {shift.earliestCheckIn ? <> · Du kan checka in från <b className="text-ink">{hhmm(shift.earliestCheckIn)}</b></> : null}
    </p>
  ) : null;

  // A. Pågående pass
  if (active) {
    const t = TONE_CLASS[active.overdue ? "orange" : "green"];
    return (
      <section aria-label="Pågående arbetspass" className="flex flex-col gap-4">
        <div className={cn("rounded-2xl border-2 p-5 text-center", t.card)} aria-live="polite">
          <p className={cn("flex items-center justify-center gap-2 text-sm font-semibold", t.text)}>
            <span className={cn("size-2.5 rounded-full", t.dot, !active.overdue && "animate-pulse")} aria-hidden />
            {active.overdue ? "Du är fortfarande incheckad" : "Du är incheckad"}
          </p>
          <p className="mt-3 text-6xl font-semibold tracking-tight tabular-nums" role="timer" aria-label="Tid sedan incheckning">{formatHms(workedNow)}</p>
          <p className="mt-1 text-xs text-ink-muted">Tid sedan incheckning ({hhmm(active.startedAt)})</p>
          <p className={cn("mt-3 text-sm", t.text)}>
            {active.overdue
              ? `Är du klar? Checka ut när du plockat klart. Glömmer du det stängs passet automatiskt kl ${hhmm(active.autoCloseAt)} och Admin måste granska tiden.`
              : "Checka ut när alla bollar är plockade. Din position kontrolleras bara vid in- och utcheckning."}
          </p>
        </div>

        {error && !awayForm ? <ErrorBox message={error.message} /> : null}

        {awayForm ? (
          <form
            className="flex flex-col gap-3 rounded-2xl border-2 border-orange-300 bg-orange-50 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              void doClockOut({ endedAtTime: awayForm.time, note: awayForm.note });
            }}
          >
            <p className="flex items-start gap-2 text-sm font-semibold text-orange-900">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {error?.message ?? "Du är inte på arbetsplatsen."}
            </p>
            <label className="text-sm font-medium text-ink" htmlFor="away-time">När slutade du? (klockslag, till exempel 21.15)</label>
            <input
              id="away-time"
              inputMode="numeric"
              autoComplete="off"
              required
              value={awayForm.time}
              onChange={(e) => setAwayForm({ ...awayForm, time: e.target.value })}
              className="h-12 rounded-lg border border-line bg-white px-3 text-lg tabular-nums"
              placeholder="21.15"
            />
            <label className="text-sm font-medium text-ink" htmlFor="away-note">Kort förklaring (krävs)</label>
            <input
              id="away-note"
              autoComplete="off"
              required
              minLength={3}
              maxLength={300}
              value={awayForm.note}
              onChange={(e) => setAwayForm({ ...awayForm, note: e.target.value })}
              className="h-12 rounded-lg border border-line bg-white px-3 text-base"
              placeholder="Glömde checka ut, åkte hem"
            />
            <p className="text-xs text-orange-900">Passet skickas till Admin för granskning. Ingen tid betalas ut förrän Admin har godkänt den.</p>
            <div className="grid grid-cols-2 gap-3">
              <button type="button" onClick={() => { setAwayForm(null); setError(null); }} className="h-14 rounded-xl border border-line bg-white text-base font-medium">Avbryt</button>
              <button type="submit" disabled={pending === "out"} className="h-14 rounded-xl bg-danger-600 text-base font-semibold text-white disabled:opacity-60">
                {pending === "out" ? "Skickar…" : "Checka ut"}
              </button>
            </div>
          </form>
        ) : confirmOut ? (
          <div className="rounded-2xl border-2 border-danger-200 bg-white p-4" role="alertdialog" aria-label="Bekräfta utcheckning">
            <p className="mb-3 text-center text-base font-semibold">Är alla bollar plockade?</p>
            <div className="grid grid-cols-2 gap-3">
              <button type="button" onClick={() => setConfirmOut(false)} className="h-14 rounded-xl border border-line bg-white text-base font-medium">Nej, fortsätt</button>
              <button type="button" disabled={pending === "out"} onClick={() => void doClockOut()} className="h-14 rounded-xl bg-danger-600 text-base font-semibold text-white disabled:opacity-60">
                {pending === "out" ? "Hämtar position…" : "Ja, checka ut"}
              </button>
            </div>
            <p className="mt-2 text-center text-xs text-ink-muted">Du måste vara på golfanläggningen. Din position läses av en gång.</p>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmOut(true)} className="flex h-16 w-full items-center justify-center gap-3 rounded-2xl bg-danger-600 text-xl font-semibold text-white shadow-card active:bg-danger-700">
            <LogOut className="size-6" aria-hidden /> Checka ut
          </button>
        )}
        {sim}
      </section>
    );
  }

  // B. Klar (sammanfattning)
  const fin = summary ?? (state.finished ? { ...state.finished } : null);
  if (fin) {
    return (
      <section aria-label="Arbetspasset är slutfört" className="flex flex-col gap-4">
        <div className={cn("rounded-2xl border-2 p-5 text-center", fin.needsReview ? "border-orange-300 bg-orange-50" : "border-brand-300 bg-brand-50")}>
          {fin.needsReview ? <ShieldAlert className="mx-auto size-10 text-orange-700" aria-hidden /> : <CheckCircle2 className="mx-auto size-10 text-brand-700" aria-hidden />}
          <h2 className={cn("mt-2 text-xl font-semibold", fin.needsReview ? "text-orange-900" : "text-brand-900")}>{fin.needsReview ? "Passet är utcheckat och granskas av Admin" : "Bra jobbat, passet är slutfört"}</h2>
          <p className={cn("mt-1 text-sm", fin.needsReview ? "text-orange-900" : "text-brand-800")}>
            {fin.needsReview ? "Admin tittar på tiden innan den godkänns." : "Din tid är sparad och skickad till Admin för godkännande."}
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <Fact label="Incheckning" value={hhmm(fin.startedAt)} />
          <Fact label="Utcheckning" value={hhmm(fin.endedAt)} />
          <div className="col-span-2 rounded-xl border border-brand-300 bg-white p-4 text-center">
            <dt className="text-xs text-ink-muted">Registrerad arbetstid</dt>
            <dd className="mt-1 text-3xl font-semibold tabular-nums">{formatMinutes(fin.registeredMinutes)}</dd>
          </div>
          <div className="col-span-2"><Fact label="Läge" value={"status" in fin && fin.status !== "PRELIMINARY" ? "Godkänt av Admin" : "Väntar på Admin"} /></div>
        </dl>
        {fin.needsReview ? (
          <p className="rounded-xl border border-line bg-white p-3 text-sm text-ink-muted">
            Admin granskar tiden eftersom{" "}
            {fin.reviewReasons.some((r) => r.startsWith("Utcheckad utanför")) ? "du checkade ut utanför rangen"
              : fin.reviewReasons.some((r) => r.startsWith("Glömd utcheckning")) ? "passet stängdes av sig självt när du inte checkade ut"
              : fin.reviewReasons.some((r) => r.startsWith("Utcheckad utan")) ? "appen inte kunde se var du var"
              : "något ser ovanligt ut"}
            . Du får betalt för tiden när Admin har godkänt den.
          </p>
        ) : null}
        <p className="text-center text-xs text-ink-muted">Din position kontrollerades vid in- och utcheckning. Inga positioner sparas.</p>
      </section>
    );
  }

  // C. Ej incheckad
  const st = state.availability.status;
  if (st === "AVAILABLE") {
    return (
      <section aria-label="Checka in" className="flex flex-col gap-4">
        <div className="rounded-2xl border-2 border-brand-300 bg-brand-50 p-5 text-center">
          <p className="text-sm font-semibold text-brand-900">Du kan checka in nu</p>
          <div className="mt-2">{dayLine}</div>
        </div>
        {!state.areaConfigured ? (
          <div className="flex gap-2 rounded-xl border border-orange-300 bg-orange-50 p-3 text-sm text-orange-900">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> Arbetsområdet är inte inställt än. Kontakta Admin, du kan inte checka in förrän det är gjort.
          </div>
        ) : null}
        {error ? <ErrorBox message={error.message} /> : null}
        <button type="button" disabled={pending === "in" || !online} onClick={doClockIn} className="flex h-16 w-full items-center justify-center gap-3 rounded-2xl bg-brand-700 text-xl font-semibold text-white shadow-card active:bg-brand-800 disabled:opacity-60">
          <Play className="size-6" aria-hidden /> {pending === "in" ? "Hämtar position…" : "Checka in"}
        </button>
        {!online ? <p className="text-center text-sm text-orange-800">Ingen internetuppkoppling. Du kan inte checka in just nu.</p> : null}
        <p className="text-center text-xs text-ink-muted">Du måste vara på golfanläggningen. Din position läses av en gång när du trycker.</p>
        {sim}
      </section>
    );
  }
  if (st === "TOO_EARLY") {
    const secs = Math.ceil(secondsUntilOpen);
    const mins = Math.ceil(secs / 60);
    return (
      <section aria-label="Incheckning öppnar snart" className="flex flex-col gap-4">
        <div className="rounded-2xl border-2 border-line bg-white p-5 text-center">
          <Clock className="mx-auto size-8 text-ink-muted" aria-hidden />
          <p className="mt-2 text-lg font-semibold">Incheckning öppnar om {secs >= 3600 ? `${Math.floor(secs / 3600)} h ${mins - Math.floor(secs / 3600) * 60} min` : `${mins} minuter`}</p>
          <p className="text-4xl font-semibold tabular-nums" role="timer">{formatHms(secs)}</p>
          <div className="mt-3 flex flex-col gap-1">{dayLine}</div>
          <p className="mt-2 text-sm text-ink-muted">Du kan inte checka in förrän {state.settings.checkInMarginMinutes} minuter före stängning. Du arbetar tills alla bollar är plockade.</p>
        </div>
        <button type="button" disabled className="flex h-16 w-full items-center justify-center gap-3 rounded-2xl bg-stone-300 text-xl font-semibold text-white" aria-disabled>
          <Play className="size-6" aria-hidden /> Checka in
        </button>
        {sim}
      </section>
    );
  }
  const messages: Record<string, string> = {
    NO_SHIFT: "Du är inte schemalagd idag.",
    CLOSED_DAY: "Rangen är stängd idag.",
    CANCELLED: "Dagens pass är inställt.",
    NOT_PUBLISHED: "Dagens pass är inte publicerat än.",
    WINDOW_ENDED: "Arbetsdagen är över. Kontakta Admin om du har arbetat.",
  };
  return (
    <section aria-label="Inget pass" className="flex flex-col gap-4">
      <div className="rounded-2xl border-2 border-line bg-white p-5 text-center">
        <MapPin className="mx-auto size-8 text-ink-muted" aria-hidden />
        <p className="mt-2 text-lg font-semibold">{messages[st] ?? "Inget pågående pass."}</p>
        {state.next ? (
          <p className="mt-2 text-sm text-ink-muted">Nästa pass: <b className="text-ink first-letter:uppercase">{longDate(state.next.date)}</b>{state.next.earliestCheckIn ? `. Checka in från ${hhmm(state.next.earliestCheckIn)}` : ""}. Rangen stänger {state.next.closeTime?.replace(":", ".")}.</p>
        ) : (
          <p className="mt-2 text-sm text-ink-muted">Du har inga kommande arbetsdagar just nu.</p>
        )}
      </div>
      {sim}
    </section>
  );
}

/** "söndag 29 november" av "2026-11-29" (Stockholm). */
const longDate = (d: string) => new Intl.DateTimeFormat("sv-SE", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Stockholm" }).format(new Date(`${d}T12:00:00`));

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-white p-3">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="mt-0.5 font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function ErrorBox({ message }: { message: string }) {
  return (
    <div role="alert" className="flex gap-2 rounded-xl border border-danger-200 bg-danger-50 p-3 text-sm text-danger-700">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{message}</span>
    </div>
  );
}
