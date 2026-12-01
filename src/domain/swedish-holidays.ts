/**
 * Svenska allmänna helgdagar (röda dagar), beräknade ur reglerna. Ingen tabell att underhålla.
 * Datum är "YYYY-MM-DD" (kalenderdatum, ingen tidszon).
 *
 * Med: nyårsdagen, trettondedag jul, långfredagen, påskdagen, annandag påsk, första maj, Kristi himmelsfärds dag,
 * pingstdagen, nationaldagen, midsommardagen, alla helgons dag, juldagen och annandag jul.
 * Inte med (inte allmänna helgdagar): julafton, midsommarafton, nyårsafton, påskafton och skärtorsdagen.
 */

type Ymd = { y: number; m: number; d: number };

const pad = (n: number) => String(n).padStart(2, "0");
const fmt = ({ y, m, d }: Ymd) => `${y}-${pad(m)}-${pad(d)}`;

/** Påskdagen (västerländsk, gregorianska kalendern). Anonymous Gregorian algorithm (Meeus/Jones/Butcher). */
export function easterSunday(year: number): Ymd {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { y: year, m: month, d: day };
}

/** Veckodag för ett kalenderdatum: 0 = söndag … 6 = lördag. */
function weekdayOf({ y, m, d }: Ymd): number {
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function addDays({ y, m, d }: Ymd, days: number): Ymd {
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** Den första lördagen på eller efter ett datum. */
function saturdayOnOrAfter(date: Ymd): Ymd {
  return addDays(date, (6 - weekdayOf(date) + 7) % 7);
}

/** Alla helgdagar ett år: datum -> namn. */
export function swedishHolidays(year: number): Map<string, string> {
  const easter = easterSunday(year);
  const days: [Ymd, string][] = [
    [{ y: year, m: 1, d: 1 }, "Nyårsdagen"],
    [{ y: year, m: 1, d: 6 }, "Trettondedag jul"],
    [addDays(easter, -2), "Långfredagen"],
    [easter, "Påskdagen"],
    [addDays(easter, 1), "Annandag påsk"],
    [{ y: year, m: 5, d: 1 }, "Första maj"],
    [addDays(easter, 39), "Kristi himmelsfärds dag"],
    [addDays(easter, 49), "Pingstdagen"],
    [{ y: year, m: 6, d: 6 }, "Nationaldagen"],
    [saturdayOnOrAfter({ y: year, m: 6, d: 20 }), "Midsommardagen"],
    [saturdayOnOrAfter({ y: year, m: 10, d: 31 }), "Alla helgons dag"],
    [{ y: year, m: 12, d: 25 }, "Juldagen"],
    [{ y: year, m: 12, d: 26 }, "Annandag jul"],
  ];
  return new Map(days.map(([ymd, name]) => [fmt(ymd), name]));
}

function parse(date: string): Ymd | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}

/** Är datumet en allmän helgdag (röd dag, utom söndagar som inte är helgdag)? */
export function swedishHolidayName(date: string): string | null {
  const ymd = parse(date);
  return ymd ? (swedishHolidays(ymd.y).get(date) ?? null) : null;
}

/** Lördag, söndag eller allmän helgdag. Används för rangens helgöppettider. */
export function isWeekendOrHoliday(date: string): boolean {
  const ymd = parse(date);
  if (!ymd) return false;
  const wd = weekdayOf(ymd);
  return wd === 0 || wd === 6 || swedishHolidays(ymd.y).has(date);
}
