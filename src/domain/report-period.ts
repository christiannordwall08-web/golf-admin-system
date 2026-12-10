import { DateTime } from "luxon";
import { monthParam, parseMonthParam, shiftMonth } from "./calendar";
import { STOCKHOLM_TZ, addDaysToDateString, stockholmDateOf } from "./time";

/**
 * Perioder för rapporter och redovisningspaket: en ISO-vecka (måndag–söndag), en kalendermånad eller ett eget
 * datumintervall. Alla datum är Stockholm-datum (YYYY-MM-DD), från och med `from` till och med `to`.
 */
export type ReportPeriod = { kind: "week" | "month" | "custom"; from: string; to: string; label: string; key: string };

/** Längsta egna intervall (skydd mot jättefiler). */
export const MAX_PERIOD_DAYS = 93;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(d: string): boolean {
  return DATE.test(d) && DateTime.fromISO(d, { zone: STOCKHOLM_TZ }).isValid;
}

/** Veckan (måndag–söndag) som innehåller datumet. Nyckel: "2026-W49". */
export function weekPeriod(date: string): ReportPeriod {
  const dt = DateTime.fromISO(date, { zone: STOCKHOLM_TZ });
  if (!dt.isValid) throw new RangeError("Ogiltigt datum");
  const monday = dt.startOf("week"); // luxon: ISO-vecka, måndag först
  const from = monday.toISODate()!;
  const key = `${monday.weekYear}-W${String(monday.weekNumber).padStart(2, "0")}`;
  return { kind: "week", from, to: addDaysToDateString(from, 6), label: `Vecka ${monday.weekNumber} ${monday.weekYear}`, key };
}

export function monthPeriod(ym: { year: number; month: number }): ReportPeriod {
  const from = `${monthParam(ym)}-01`;
  const to = addDaysToDateString(`${monthParam(shiftMonth(ym, 1))}-01`, -1);
  const name = DateTime.fromObject({ year: ym.year, month: ym.month, day: 1 }, { zone: STOCKHOLM_TZ }).setLocale("sv").toFormat("LLLL yyyy");
  return { kind: "month", from, to, label: name.charAt(0).toUpperCase() + name.slice(1), key: monthParam(ym) };
}

/** "2026-W49" -> veckan. Null om ogiltig. */
export function parseWeekKey(key: string): ReportPeriod | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(key);
  if (!m) return null;
  const dt = DateTime.fromObject({ weekYear: Number(m[1]), weekNumber: Number(m[2]), weekday: 1 }, { zone: STOCKHOLM_TZ });
  if (!dt.isValid || dt.weekNumber !== Number(m[2])) return null;
  return weekPeriod(dt.toISODate()!);
}

/**
 * Läser en period ur adressens parametrar: ?vecka=2026-W49, ?m=2026-11 eller ?fran=…&till=… (högst MAX_PERIOD_DAYS dagar).
 * Ogiltigt eller saknat ger innevarande månad, så en sida aldrig går sönder av en felskriven adress.
 */
export function parsePeriodParams(p: { vecka?: string | null; m?: string | null; fran?: string | null; till?: string | null }, now: Date): ReportPeriod {
  if (p.vecka) {
    const w = parseWeekKey(p.vecka);
    if (w) return w;
  }
  if (p.fran && p.till && isRealDate(p.fran) && isRealDate(p.till) && p.fran <= p.till && daysInPeriod({ from: p.fran, to: p.till }) <= MAX_PERIOD_DAYS) {
    return { kind: "custom", from: p.fran, to: p.till, label: `${p.fran} – ${p.till}`, key: `${p.fran}_${p.till}` };
  }
  return monthPeriod(parseMonthParam(p.m ?? undefined, now));
}

/**
 * Kontrollerar adressens periodparametrar för nedladdningar, där en tyst reserv (innevarande månad) kan ge fel underlag.
 * Null om de är giltiga eller saknas helt, annars ett svenskt felmeddelande.
 */
export function periodParamsProblem(p: { vecka?: string | null; m?: string | null; fran?: string | null; till?: string | null }): string | null {
  if (p.vecka) return parseWeekKey(p.vecka) ? null : "Ogiltig vecka. Ange den som 2026-W49.";
  if (p.fran || p.till) {
    if (!p.fran || !p.till) return "Ange både från- och till-datum.";
    if (!isRealDate(p.fran) || !isRealDate(p.till)) return "Ogiltigt datum. Ange datum som 2026-11-30.";
    if (p.fran > p.till) return "Från-datum måste vara före till-datum.";
    if (daysInPeriod({ from: p.fran, to: p.till }) > MAX_PERIOD_DAYS) return `Perioden får vara högst ${MAX_PERIOD_DAYS} dagar.`;
    return null;
  }
  if (p.m && !/^(\d{4})-(0[1-9]|1[0-2])$/.test(p.m)) return "Ogiltig månad. Ange den som 2026-11.";
  return null;
}

export function daysInPeriod(p: { from: string; to: string }): number {
  const a = DateTime.fromISO(p.from, { zone: "UTC" });
  const b = DateTime.fromISO(p.to, { zone: "UTC" });
  return Math.round(b.diff(a, "days").days) + 1;
}

/** Alla datum i perioden, i ordning. */
export function datesInPeriod(p: { from: string; to: string }): string[] {
  return Array.from({ length: daysInPeriod(p) }, (_, i) => addDaysToDateString(p.from, i));
}

/** Perioden före (samma längd för egna intervall). */
export function previousPeriod(p: ReportPeriod): ReportPeriod {
  if (p.kind === "week") return weekPeriod(addDaysToDateString(p.from, -7));
  if (p.kind === "month") return monthPeriod(shiftMonth({ year: Number(p.from.slice(0, 4)), month: Number(p.from.slice(5, 7)) }, -1));
  const len = daysInPeriod(p);
  const to = addDaysToDateString(p.from, -1);
  const from = addDaysToDateString(to, -(len - 1));
  return { kind: "custom", from, to, label: `${from} – ${to}`, key: `${from}_${to}` };
}

/** Perioden efter (samma längd för egna intervall). */
export function nextPeriod(p: ReportPeriod): ReportPeriod {
  if (p.kind === "week") return weekPeriod(addDaysToDateString(p.to, 1));
  if (p.kind === "month") return monthPeriod(shiftMonth({ year: Number(p.from.slice(0, 4)), month: Number(p.from.slice(5, 7)) }, 1));
  const len = daysInPeriod(p);
  const from = addDaysToDateString(p.to, 1);
  const to = addDaysToDateString(from, len - 1);
  return { kind: "custom", from, to, label: `${from} – ${to}`, key: `${from}_${to}` };
}

/** Adressparametrar som ger tillbaka samma period. */
export function periodQuery(p: ReportPeriod): string {
  return p.kind === "week" ? `vecka=${p.key}` : p.kind === "month" ? `m=${p.key}` : `fran=${p.from}&till=${p.to}`;
}

/** Senaste hela vecka och månad (för snabbval): "förra veckan" och "förra månaden" räknat från idag. */
export function quickPeriods(now: Date): { label: string; period: ReportPeriod }[] {
  const today = stockholmDateOf(now);
  const thisWeek = weekPeriod(today);
  const thisMonth = monthPeriod(parseMonthParam(undefined, now));
  return [
    { label: "Denna vecka", period: thisWeek },
    { label: "Förra veckan", period: previousPeriod(thisWeek) },
    { label: "Denna månad", period: thisMonth },
    { label: "Förra månaden", period: previousPeriod(thisMonth) },
  ];
}
