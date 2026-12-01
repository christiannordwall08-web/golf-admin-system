import { compensationOre } from "./money";
import { type RatePeriod, resolveRateForDate } from "./pay-rates";

/**
 * En anställds år i siffror (Admins personsida): pass, godkänd tid och godkänd ersättning, totalt och per månad.
 * Ren funktion utan databas. Bara GODKÄND tid ger ersättning (samma regel som löneunderlaget); preliminär tid räknas inte.
 * Ersättningen räknas med den timlön som gällde arbetsdagen. Dagar utan timlön räknas inte, men räknas upp så att Admin ser det.
 */

export type YearShift = { localDate: string; startsAt: Date; workStatus: "SCHEDULED" | "COMPLETED" | "CANCELLED" | "ABSENT" };
export type YearEntry = { workDate: string; approvedMinutes: number | null };

export type MonthTotals = { month: number; approvedMinutes: number; compensationOre: number; shifts: number };

export type YearSummary = {
  year: number;
  /** Pass som har börjat och inte är inställda eller frånvaro. */
  shiftsDone: number;
  shiftsUpcoming: number;
  shiftsCancelled: number;
  shiftsAbsent: number;
  approvedMinutes: number;
  compensationOre: number;
  /** Godkända registreringar en dag utan timlön (ingen ersättning räknad). */
  entriesMissingRate: number;
  months: MonthTotals[];
};

const monthOf = (date: string) => Number(date.slice(5, 7));

export function summarizeEmployeeYear(input: {
  year: number;
  shifts: readonly YearShift[];
  entries: readonly YearEntry[];
  rates: readonly RatePeriod[];
  now: Date;
}): YearSummary {
  const months: MonthTotals[] = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, approvedMinutes: 0, compensationOre: 0, shifts: 0 }));
  const prefix = `${input.year}-`;
  let shiftsDone = 0;
  let shiftsUpcoming = 0;
  let shiftsCancelled = 0;
  let shiftsAbsent = 0;
  for (const s of input.shifts) {
    if (!s.localDate.startsWith(prefix)) continue;
    if (s.workStatus === "CANCELLED") shiftsCancelled++;
    else if (s.workStatus === "ABSENT") shiftsAbsent++;
    else if (s.startsAt > input.now) shiftsUpcoming++;
    else {
      shiftsDone++;
      months[monthOf(s.localDate) - 1]!.shifts++;
    }
  }

  let approvedMinutes = 0;
  let compensation = 0;
  let entriesMissingRate = 0;
  for (const e of input.entries) {
    if (!e.workDate.startsWith(prefix) || e.approvedMinutes === null || e.approvedMinutes <= 0) continue;
    const m = months[monthOf(e.workDate) - 1]!;
    approvedMinutes += e.approvedMinutes;
    m.approvedMinutes += e.approvedMinutes;
    const rate = resolveRateForDate(input.rates, e.workDate);
    if (!rate) {
      entriesMissingRate++;
      continue;
    }
    const ore = compensationOre(e.approvedMinutes, rate.hourlyRateOre);
    compensation += ore;
    m.compensationOre += ore;
  }

  return { year: input.year, shiftsDone, shiftsUpcoming, shiftsCancelled, shiftsAbsent, approvedMinutes, compensationOre: compensation, entriesMissingRate, months };
}
