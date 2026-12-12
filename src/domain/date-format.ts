import { DateTime } from "luxon";

/**
 * Datum som visas för människor. Två format, inget annat (se docs/ORDLISTA.md):
 *  - kort, i listor, tabeller och notiser: "ons 9 dec" (med år bara när det inte är innevarande år: "ons 9 dec 2025")
 *  - långt, i rubriker och löptext: "onsdag 9 december 2026"
 * ISO ("2026-12-09") används bara i filer och mellan system, aldrig i texter som personer läser.
 * Indata är ett kalenderdatum "YYYY-MM-DD" (Stockholm-datum), så ingen tidszon påverkar resultatet.
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parse(date: string): DateTime {
  const dt = DateTime.fromISO(date, { zone: "utc" }).setLocale("sv");
  if (!DATE_RE.test(date) || !dt.isValid) throw new RangeError(`Ogiltigt datum: "${date}"`);
  return dt;
}

/** "ons 9 dec" – och "ons 9 dec 2025" när `today` anges och året skiljer sig. */
export function formatDayShort(date: string, today?: string): string {
  const dt = parse(date);
  const base = dt.toFormat("ccc d LLL").replaceAll(".", "");
  return today && today.slice(0, 4) !== date.slice(0, 4) ? `${base} ${dt.year}` : base;
}

/** "onsdag 9 december 2026". */
export function formatDayLong(date: string): string {
  return parse(date).toFormat("cccc d LLLL yyyy");
}
