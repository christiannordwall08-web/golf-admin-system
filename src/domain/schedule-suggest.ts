import { addDaysToDateString } from "./time";

/**
 * Schemaförslag för golfshopens juniorer. En vanlig, förklarbar uträkning (ingen extern AI-tjänst, ingen kostnad, inga personuppgifter lämnar systemet).
 * Rena funktioner utan databas. Resultatet är bara ett FÖRSLAG: inget skapas, publiceras eller fastställs här. Admin granskar och bestämmer.
 *
 * Regler som aldrig bryts (hårda): man föreslås inte en dag man inte kan eller har ledigt, inte en dag man redan har ett pass som krockar, och högst ett pass per dag.
 * Regler som vägs mot varandra (mjuka, lägre poäng = bättre):
 *   - rättvis fördelning av antal pass (även med hänsyn till timmar de senaste månaderna),
 *   - rättvis fördelning av helgpass (lördag, söndag och röda dagar, även tidigare helgpass),
 *   - önskade dagar ("gärna") väger in, och önskat antal pass,
 *   - den som ofta bytt bort pass nyligen får lite färre,
 *   - helst inte två dagar i rad.
 */
export type SuggestPerson = {
  id: string;
  name: string;
  wantedShifts: number | null;
  /** Dagar personen inte kan (önskemål eller ledighet). */
  cannot: ReadonlySet<string>;
  prefer: ReadonlySet<string>;
  /** Dagar där personen redan har ett pass som krockar med passtiden. */
  blocked: ReadonlySet<string>;
  /** Pass som redan ligger inne den här månaden (utkast och publicerade). */
  existing: { shifts: number; weekendShifts: number; dates: ReadonlySet<string> };
  /** Tidigare månader: arbetade minuter, helgpass och antal bortbytta pass. */
  history: { minutes: number; weekendShifts: number; swapsAway: number };
};

/** En dag som ska bemannas: `need` = hur många fler personer som behövs den dagen (efter det som redan ligger inne). */
export type SuggestDay = { date: string; weekend: boolean; need: number };

export type Assignment = { date: string; personId: string; reasons: string[] };
export type Unfilled = { date: string; missing: number; why: string };
export type PersonSummary = { personId: string; name: string; added: number; total: number; addedMinutes: number; weekendTotal: number; preferGranted: number; wantedShifts: number | null };
export type Suggestion = { assignments: Assignment[]; unfilled: Unfilled[]; people: PersonSummary[] };

/**
 * Rättvisa mäts mot en kvot: hur många pass var och en bör ha den här månaden (alla pass delat på alla). Under kvoten väger antalet pass lite
 * (`load`), över kvoten väger det mycket (`overQuota`), så att önskemål får avgöra så länge ingen får mer än sin beskärda del.
 */
export const WEIGHTS = { load: 2, overQuota: 12, historyPerHour: 0.5, weekendLoad: 2, weekendOverQuota: 12, historyWeekend: 3, prefer: -8, wantedOver: 25, wantedUnder: -1.5, swapAway: 0.5, adjacent: 3 } as const;

export function slotMinutes(from: string, to: string): number {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return Math.max(0, m(to) - m(from));
}

const byName = (a: SuggestPerson, b: SuggestPerson) => a.name.localeCompare(b.name, "sv") || a.id.localeCompare(b.id);

export function buildSuggestion(input: { people: readonly SuggestPerson[]; days: readonly SuggestDay[]; from: string; to: string }): Suggestion {
  const people = [...input.people].sort(byName);
  const minutes = slotMinutes(input.from, input.to);
  const n = Math.max(1, people.length);
  const avgHistory = people.reduce((sum, p) => sum + p.history.minutes, 0) / n;
  const avgHistoryWeekend = people.reduce((sum, p) => sum + p.history.weekendShifts, 0) / n;
  const needTotal = input.days.reduce((sum, d) => sum + Math.max(0, d.need), 0);
  const needWeekend = input.days.reduce((sum, d) => sum + (d.weekend ? Math.max(0, d.need) : 0), 0);
  const quota = Math.ceil((needTotal + people.reduce((sum, p) => sum + p.existing.shifts, 0)) / n);
  const weekendQuota = Math.ceil((needWeekend + people.reduce((sum, p) => sum + p.existing.weekendShifts, 0)) / n);

  const state = new Map(people.map((p) => [p.id, { added: 0, addedWeekend: 0, preferGranted: 0, dates: new Set<string>() }]));
  const hasOn = (p: SuggestPerson, date: string) => p.existing.dates.has(date) || state.get(p.id)!.dates.has(date);
  const eligible = (p: SuggestPerson, date: string) => !p.cannot.has(date) && !p.blocked.has(date) && !hasOn(p, date);

  const assignments: Assignment[] = [];
  const unfilled: Unfilled[] = [];

  const load = (p: SuggestPerson) => p.existing.shifts + state.get(p.id)!.added;
  const record = (p: SuggestPerson, day: SuggestDay) => {
    const st = state.get(p.id)!;
    const weekendLoad = p.history.weekendShifts + p.existing.weekendShifts + st.addedWeekend;
    const reasons: string[] = [];
    if (p.prefer.has(day.date)) reasons.push("Önskade den här dagen");
    reasons.push(`Har ${load(p)} pass hittills i månaden`);
    if (day.weekend) reasons.push(`Har ${weekendLoad} helgpass (inklusive tidigare månader)`);
    if (p.wantedShifts !== null) reasons.push(`Vill ha ${p.wantedShifts} pass`);
    assignments.push({ date: day.date, personId: p.id, reasons });
    st.added++;
    if (day.weekend) st.addedWeekend++;
    if (p.prefer.has(day.date)) st.preferGranted++;
    st.dates.add(day.date);
  };

  const remaining = new Map(input.days.map((d) => [d.date, Math.max(0, d.need)]));
  const dayOf = new Map(input.days.map((d) => [d.date, d]));

  // Steg 1: önskade dagar. Den som önskat en dag får den, så länge hen inte därmed får mer än sin beskärda del (kvoten, eller sitt önskade antal pass).
  // Görs först, annars hinner de mest begränsade dagarna fylla upp personen innan önskemålet kommer på tur.
  for (const day of [...input.days].sort((a, b) => a.date.localeCompare(b.date))) {
    const cap = (p: SuggestPerson) => (p.wantedShifts !== null ? Math.min(quota, p.wantedShifts) : quota);
    const wantsIt = people.filter((p) => p.prefer.has(day.date) && eligible(p, day.date) && load(p) + 1 <= cap(p)).sort((a, b) => load(a) - load(b) || byName(a, b));
    for (const p of wantsIt) {
      if ((remaining.get(day.date) ?? 0) <= 0) break;
      record(p, day);
      remaining.set(day.date, remaining.get(day.date)! - 1);
    }
  }

  // Steg 2: resten. De mest begränsade dagarna först: då hinner de få en person innan de lediga dagarna fylls av andra.
  const days = input.days
    .filter((d) => (remaining.get(d.date) ?? 0) > 0)
    .map((d) => ({ ...d, candidates: people.filter((p) => !p.cannot.has(d.date) && !p.blocked.has(d.date) && !p.existing.dates.has(d.date)).length }));
  days.sort((a, b) => a.candidates - b.candidates || a.date.localeCompare(b.date));

  for (const day of days) {
    let missing = 0;
    for (let k = 0; k < (remaining.get(day.date) ?? 0); k++) {
      const pool = people.filter((p) => eligible(p, day.date));
      if (pool.length === 0) {
        missing++;
        continue;
      }
      let best: { p: SuggestPerson; score: number } | null = null;
      for (const p of pool) {
        const st = state.get(p.id)!;
        const l = load(p);
        const weekendLoad = p.existing.weekendShifts + st.addedWeekend;
        let score = WEIGHTS.load * l + WEIGHTS.overQuota * Math.max(0, l + 1 - quota) + (WEIGHTS.historyPerHour * (p.history.minutes - avgHistory)) / 60 + WEIGHTS.swapAway * p.history.swapsAway;
        if (day.weekend) score += WEIGHTS.weekendLoad * weekendLoad + WEIGHTS.weekendOverQuota * Math.max(0, weekendLoad + 1 - weekendQuota) + WEIGHTS.historyWeekend * (p.history.weekendShifts - avgHistoryWeekend);
        if (p.prefer.has(day.date)) score += WEIGHTS.prefer;
        if (p.wantedShifts !== null) score += l + 1 > p.wantedShifts ? WEIGHTS.wantedOver * (l + 1 - p.wantedShifts) : WEIGHTS.wantedUnder * (p.wantedShifts - l);
        const near = [addDaysToDateString(day.date, -1), addDaysToDateString(day.date, 1)];
        if (near.some((d) => hasOn(p, d))) score += WEIGHTS.adjacent;
        if (!best || score < best.score - 1e-9) best = { p, score };
      }
      record(best!.p, dayOf.get(day.date)!);
    }
    if (missing > 0) {
      const why = people
        .map((p) => `${p.name} (${p.cannot.has(day.date) ? "kan inte" : p.blocked.has(day.date) ? "har ett pass som krockar" : "har redan pass den dagen"})`)
        .join(", ");
      unfilled.push({ date: day.date, missing, why: people.length === 0 ? "Ingen person ingår i schemaförslag." : `Ingen kunde: ${why}` });
    }
  }

  assignments.sort((a, b) => a.date.localeCompare(b.date) || a.personId.localeCompare(b.personId));
  unfilled.sort((a, b) => a.date.localeCompare(b.date));
  return {
    assignments,
    unfilled,
    people: people.map((p) => {
      const st = state.get(p.id)!;
      return {
        personId: p.id,
        name: p.name,
        added: st.added,
        total: p.existing.shifts + st.added,
        addedMinutes: st.added * minutes,
        weekendTotal: p.existing.weekendShifts + st.addedWeekend,
        preferGranted: st.preferGranted,
        wantedShifts: p.wantedShifts,
      };
    }),
  };
}
