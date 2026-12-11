"use client";

import { AlertTriangle, Camera, CheckCircle2, Clock, LogOut, Play, QrCode, ShieldAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { logoutAction } from "@/app/login/actions";
import { cn } from "@/lib/utils";
import type { PanelSnapshot, PanelState } from "@/modules/bollplockare/server/panel";
import { clockInAction, clockOutAction } from "../actions";
import { JUST_CHECKED_IN_SECONDS, TONE_CLASS, formatHms, formatMinutes, hhmm, opensAfterSessionEnds } from "./clock-labels";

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

const subscribeOnline = (cb: () => void) => {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
};

/**
 * Förminskar en bild i telefonen innan den skickas: högst 1600 pixlar på långsidan, ny JPEG. Då blir filen liten (cirka 300 kB) och all
 * platsinformation i originalet följer inte med. Servern tar bort metadata en gång till och litar aldrig på detta.
 */
async function shrinkPhoto(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Kunde inte förminska bilden."))), "image/jpeg", 0.82));
}

type Failure = { code: string; message: string };
type Finished = { totalMinutes: number; registeredMinutes: number; startedAt: string; endedAt: string; needsReview: boolean; reviewReasons: string[] };

/** Remountas av sidan vid varje serveruppdatering (key), så att panelen alltid startar från serverns läge. */
export function ClockPanel({
  initial,
  token,
  sessionExpiresAt,
}: {
  initial: PanelState;
  /** Finns bara när man kommit via QR-koden på skylten: då visas knapparna. */
  token?: string;
  /** När inloggningen går ut (ISO). Scanning-inloggningen är kortlivad. */
  sessionExpiresAt?: string;
}) {
  return <ClockPanelInner key={initial.serverNow} initial={initial} token={token} sessionExpiresAt={sessionExpiresAt} />;
}

function ClockPanelInner({ initial, token, sessionExpiresAt }: { initial: PanelState; token?: string; sessionExpiresAt?: string }) {
  const router = useRouter();
  const state = initial;
  // Läget vid mottagandet (serverns tid + klientens klocka då). Timern räknas därifrån, så klientens klocka aldrig jämförs mot serverns.
  const [base] = useState<{ snap: PanelSnapshot | null; at: number }>(() => ({ snap: initial.active, at: Date.now() }));
  const [countdownBase] = useState(() => ({ seconds: initial.availability.secondsUntil ?? 0, at: Date.now() }));
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const [confirmOut, setConfirmOut] = useState(false);
  const [summary, setSummary] = useState<Finished | null>(null);
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [skipPhoto, setSkipPhoto] = useState(false);
  const [name, setName] = useState("");
  // Nyss incheckad: visa en bekräftelse i stället för frågan om utcheckning (tills personen själv väljer att checka ut).
  const [showOutQuestion, setShowOutQuestion] = useState(() => !initial.active || initial.active.workedSeconds >= JUST_CHECKED_IN_SECONDS);
  // Svaret på en incheckning kom inte fram (dålig uppkoppling): hämta läget från servern igen när telefonen är online.
  const [staleAfterNetworkError, setStaleAfterNetworkError] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const nowMs = useSyncExternalStore(subscribeClock, () => clockNow, () => 0);

  const active = base.snap;
  const elapsed = nowMs ? (nowMs - base.at) / 1000 : 0;
  const workedNow = active ? active.workedSeconds + elapsed : 0;
  const secondsUntilOpen = Math.max(0, countdownBase.seconds - (nowMs ? (nowMs - countdownBase.at) / 1000 : 0));

  // Öppnar incheckningen först efter att inloggningen gått ut, räknas det inte ner: personen ska komma tillbaka och scanna igen.
  const waitOutlivesLogin =
    state.availability.status === "TOO_EARLY" && opensAfterSessionEnds(countdownBase.seconds, initial.serverNow, sessionExpiresAt);
  // Nedräkningen når noll: hämta nytt läge så att incheckningen öppnas.
  const needsRefresh = state.availability.status === "TOO_EARLY" && !waitOutlivesLogin && nowMs > 0 && secondsUntilOpen <= 0;
  useEffect(() => {
    if (needsRefresh) router.refresh();
  }, [needsRefresh, router]);
  useEffect(() => {
    if (staleAfterNetworkError && online) router.refresh();
  }, [staleAfterNetworkError, online, router]);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);

  async function doClockIn() {
    if (!token) return;
    setPending(true);
    setError(null);
    try {
      const r = await clockInAction(token);
      if (r.ok) router.refresh();
      else {
        setError({ code: r.code, message: r.message });
        // Redan incheckad eller klar (till exempel efter ett svar som inte kom fram, eller på en annan flik): visa serverns läge.
        if (r.code === "ALREADY_ACTIVE" || r.code === "ALREADY_DONE") router.refresh();
      }
    } catch {
      setError({ code: "NETWORK", message: "Ingen internetuppkoppling. Försök igen när du är online." });
      setStaleAfterNetworkError(true);
    } finally {
      setPending(false);
    }
  }

  async function onPhoto(file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      const blob = await shrinkPhoto(file);
      setPhoto({ blob, url: URL.createObjectURL(blob) });
      setSkipPhoto(false);
    } catch {
      setError({ code: "PHOTO", message: "Bilden gick inte att läsa. Ta en ny bild." });
    }
  }

  async function doClockOut() {
    if (!token) return;
    setPending(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("token", token);
      fd.set("attestedName", name);
      if (photo) fd.set("photo", photo.blob, "foto.jpg");
      else if (skipPhoto) fd.set("skipPhoto", "1");
      const r = await clockOutAction(fd);
      if (r.ok && r.finished) {
        setSummary(r.finished);
        setConfirmOut(false);
        router.refresh();
      } else if (!r.ok) {
        setError({ code: r.code, message: r.message });
        if (r.code === "NOT_ACTIVE") router.refresh();
      }
    } catch {
      setError({ code: "NETWORK", message: "Ingen internetuppkoppling. Din tid sparas först när du checkat ut. Försök igen när du är online." });
    } finally {
      setPending(false);
    }
  }

  const shift = state.shift;
  const dayLine = shift ? (
    <p className="text-sm text-ink-muted">
      Rangen stänger <b className="text-ink">{shift.closeTime?.replace(":", ".") ?? "–"}</b>
      {shift.earliestCheckIn ? <> · Du kan checka in från <b className="text-ink">{hhmm(shift.earliestCheckIn)}</b></> : null}
    </p>
  ) : null;
  const notYou = (
    <form action={logoutAction} className="text-center">
      <button type="submit" className="text-sm text-ink-muted underline">Det är inte jag, logga ut</button>
    </form>
  );

  // A. Pågående pass
  if (active) {
    const t = TONE_CLASS[active.overdue ? "orange" : "green"];
    const needPhoto = state.settings.photoRequired && !photo && !skipPhoto;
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
              ? `Är du klar? Scanna koden på skylten för att checka ut. Glömmer du det stängs passet automatiskt kl ${hhmm(active.autoCloseAt)} och Admin måste granska tiden.`
              : "När alla bollar är plockade scannar du koden på skylten igen för att checka ut."}
          </p>
        </div>

        {error ? <ErrorBox message={error.message} /> : null}

        {!token ? (
          <div className="flex items-start gap-3 rounded-2xl border border-line bg-white p-4 text-sm">
            <QrCode className="mt-0.5 size-6 shrink-0 text-brand-700" aria-hidden />
            <p><b>Så checkar du ut:</b> scanna QR-koden på skylten på rangen med telefonens kamera. Då öppnas den här sidan med en knapp för att checka ut.</p>
          </div>
        ) : !showOutQuestion ? (
          <div className="flex flex-col items-center gap-2 rounded-2xl border border-brand-300 bg-white p-4 text-center" role="status">
            <CheckCircle2 className="size-8 text-brand-700" aria-hidden />
            <p className="text-base font-semibold">Klart, du är incheckad.</p>
            <p className="text-sm text-ink-muted">Scanna skylten igen när alla bollar är plockade, så checkar du ut.</p>
            <button type="button" onClick={() => setShowOutQuestion(true)} className="mt-1 text-sm text-ink-muted underline">
              Jag vill checka ut nu
            </button>
          </div>
        ) : confirmOut ? (
          <form
            className="flex flex-col gap-4 rounded-2xl border-2 border-danger-200 bg-white p-4"
            aria-label="Checka ut"
            onSubmit={(e) => {
              e.preventDefault();
              void doClockOut();
            }}
          >
            <div>
              <p className="text-sm font-semibold">1. Ta ett foto på den färdiga rangen</p>
              <p className="text-xs text-ink-muted">Fota rangen, inte personer. Bara Admin och du själv kan se bilden.</p>
              {/* Knapparna nedan öppnar bildväljaren och har synlig fokusram. Det dolda fältet tas ur tabbordningen, annars hamnar
                  fokus på ett osynligt element (QA: ingen synlig fokusmarkering på bildväljaren). */}
              <input ref={fileRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => void onPhoto(e.target.files?.[0])} />
              {photo ? (
                <div className="mt-2 flex items-center gap-3">
                  {/* eslint-disable-next-line @next/next/no-img-element -- lokal förhandsgranskning av bilden i telefonen */}
                  <img src={photo.url} alt="Ditt foto på färdig yta" className="h-24 w-32 rounded-lg border border-line object-cover" />
                  <button type="button" onClick={() => fileRef.current?.click()} className="text-sm font-medium text-brand-700 underline">Ta om bilden</button>
                </div>
              ) : (
                <>
                  <button type="button" onClick={() => fileRef.current?.click()} className="mt-2 flex h-14 w-full items-center justify-center gap-2 rounded-xl border-2 border-brand-300 bg-brand-50 text-base font-semibold text-brand-900">
                    <Camera className="size-5" aria-hidden /> Ta foto
                  </button>
                  {state.settings.photoRequired ? (
                    <button type="button" onClick={() => setSkipPhoto((v) => !v)} className="mt-2 text-xs text-ink-muted underline">
                      {skipPhoto ? "Jag vill ta ett foto ändå" : "Jag kan inte ta något foto (Admin får veta)"}
                    </button>
                  ) : null}
                </>
              )}
            </div>
            <div>
              <label htmlFor="attest" className="text-sm font-semibold">2. Skriv ditt för- och efternamn</label>
              <p className="text-xs text-ink-muted">Det visar att tiden stämmer: {hhmm(active.startedAt)} till nu, {formatHms(workedNow).slice(0, 5)} timmar.</p>
              <input
                id="attest"
                autoComplete="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={state.employeeFullName}
                className="mt-2 h-12 w-full rounded-lg border border-line bg-white px-3 text-base"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <button type="button" onClick={() => { setConfirmOut(false); setError(null); }} className="h-14 rounded-xl border border-line bg-white text-base font-medium">Avbryt</button>
              <button type="submit" disabled={pending || !online || needPhoto || name.trim().length < 3} className="h-14 rounded-xl bg-danger-600 text-base font-semibold text-white disabled:opacity-50">
                {pending ? "Sparar…" : "Checka ut"}
              </button>
            </div>
            {!online ? <p className="text-center text-sm text-orange-800">Ingen internetuppkoppling. Du kan inte checka ut just nu.</p> : null}
          </form>
        ) : (
          <div className="rounded-2xl border-2 border-danger-200 bg-white p-4" role="group" aria-label="Vill du checka ut?">
            <p className="mb-3 text-center text-base font-semibold">Vill du checka ut? Är alla bollar plockade?</p>
            <div className="grid grid-cols-2 gap-3">
              <button type="button" onClick={() => router.push("/bollplockare")} className="h-14 rounded-xl border border-line bg-white text-base font-medium">Nej, fortsätt</button>
              <button type="button" onClick={() => setConfirmOut(true)} className="flex h-14 items-center justify-center gap-2 rounded-xl bg-danger-600 text-base font-semibold text-white">
                <LogOut className="size-5" aria-hidden /> Ja, checka ut
              </button>
            </div>
          </div>
        )}
        {token ? notYou : null}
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
            Admin kollar tiden eftersom{" "}
            {fin.reviewReasons.some((r) => r.startsWith("Glömd utcheckning")) ? "passet stängdes av sig självt när du inte checkade ut"
              : fin.reviewReasons.includes("Foto saknas") ? "det saknas ett foto"
              : fin.reviewReasons.includes("Mycket kort tid") ? "passet var väldigt kort"
              : "något ser ovanligt ut"}
            . Du får betalt för tiden när Admin har godkänt den.
          </p>
        ) : null}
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
        {error ? <ErrorBox message={error.message} /> : null}
        {token ? (
          <>
            <p className="text-center text-base">Hej <b>{state.firstName}</b>! Vill du checka in?</p>
            <button type="button" disabled={pending || !online} onClick={doClockIn} className="flex h-16 w-full items-center justify-center gap-3 rounded-2xl bg-brand-700 text-xl font-semibold text-white shadow-card active:bg-brand-800 disabled:opacity-60">
              <Play className="size-6" aria-hidden /> {pending ? "Checkar in…" : "Checka in"}
            </button>
            {!online ? <p className="text-center text-sm text-orange-800">Ingen internetuppkoppling. Du kan inte checka in just nu.</p> : null}
            {notYou}
          </>
        ) : (
          <div className="flex items-start gap-3 rounded-2xl border border-line bg-white p-4 text-sm">
            <QrCode className="mt-0.5 size-6 shrink-0 text-brand-700" aria-hidden />
            <p><b>Så checkar du in:</b> scanna QR-koden på skylten på rangen med telefonens kamera. Då öppnas den här sidan med en knapp för att checka in.</p>
          </div>
        )}
      </section>
    );
  }
  if (st === "TOO_EARLY" && waitOutlivesLogin) {
    const opensAt = state.availability.opensAt ?? state.shift?.earliestCheckIn ?? null;
    return (
      <section aria-label="Incheckning öppnar senare" className="flex flex-col gap-4">
        <div className="rounded-2xl border-2 border-line bg-white p-5 text-center">
          <Clock className="mx-auto size-8 text-ink-muted" aria-hidden />
          <p className="mt-2 text-lg font-semibold">{opensAt ? `Incheckningen öppnar kl ${hhmm(opensAt)}` : "Incheckningen har inte öppnat än"}</p>
          <div className="mt-3 flex flex-col gap-1">{dayLine}</div>
          <p className="mt-2 text-sm text-ink-muted">
            Kom tillbaka och scanna skylten igen {opensAt ? `kl ${hhmm(opensAt)}` : "när incheckningen öppnar"}. Du loggas ut innan dess, så du får logga in igen när du scannar.
          </p>
        </div>
        {token ? notYou : null}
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
        {token ? notYou : null}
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
        <QrCode className="mx-auto size-8 text-ink-muted" aria-hidden />
        <p className="mt-2 text-lg font-semibold">{messages[st] ?? "Inget pågående pass."}</p>
        {state.next ? (
          <p className="mt-2 text-sm text-ink-muted">Nästa pass: <b className="text-ink first-letter:uppercase">{longDate(state.next.date)}</b>{state.next.earliestCheckIn ? `. Checka in från ${hhmm(state.next.earliestCheckIn)}` : ""}. Rangen stänger {state.next.closeTime?.replace(":", ".")}.</p>
        ) : (
          <p className="mt-2 text-sm text-ink-muted">Du har inga kommande arbetsdagar just nu.</p>
        )}
      </div>
      {token ? notYou : null}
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
