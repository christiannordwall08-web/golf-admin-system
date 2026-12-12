/**
 * Månadens arbetstid, så som Admin ser den: hur långt månaden har kommit och vad som är nästa steg. Ren kod utan databas.
 * Golfshopens tid läggs in automatiskt när passet är slut och bollplockarnas när de checkar ut. Admin godkänner och stänger månaden.
 * En månad kan inte stängas förrän den är slut och alla tider är godkända eller korrigerade (lockPayrollMonth).
 */
export type MonthEntry = {
  category: "GOLFSHOP" | "BOLLPLOCKARE";
  status: "PRELIMINARY" | "APPROVED" | "CORRECTED" | "ABSENT" | "VOID";
  /** Passet pågår fortfarande (ingen sluttid). */
  open: boolean;
  /** Bollplockarpass som Admin måste titta på själv (något saknas eller ser ovanligt ut). */
  needsReview: boolean;
};

export type MonthStep = "LOCKED" | "EMPTY" | "APPROVE" | "REVIEW" | "MISSING_TIME" | "WAIT_MONTH_END" | "LOCK";

export type MonthProgress = {
  total: number;
  golfshop: number;
  bollplockare: number;
  /** Godkända eller korrigerade. */
  done: number;
  /** Ser rätt ut och kan godkännas direkt. */
  toApprove: number;
  /** Måste granskas av Admin. */
  needsReview: number;
  /** Pågår fortfarande. */
  ongoing: number;
  /** Pass som har passerat utan någon tid och utan beslut (hittas via passet, inte via en registrering). Månaden kan inte stängas förrän de är 0. */
  missingTime: number;
  monthEnded: boolean;
  locked: boolean;
  step: MonthStep;
};

export function monthProgress(entries: readonly MonthEntry[], opts: { monthEnded: boolean; locked: boolean; missingTime?: number }): MonthProgress {
  const counted = entries.filter((e) => e.status === "PRELIMINARY" || e.status === "APPROVED" || e.status === "CORRECTED");
  const prelim = counted.filter((e) => e.status === "PRELIMINARY");
  const ongoing = prelim.filter((e) => e.open).length;
  const closed = prelim.filter((e) => !e.open);
  const needsReview = closed.filter((e) => e.needsReview).length;
  const toApprove = closed.length - needsReview;
  const p = {
    total: counted.length,
    golfshop: counted.filter((e) => e.category === "GOLFSHOP").length,
    bollplockare: counted.filter((e) => e.category === "BOLLPLOCKARE").length,
    done: counted.length - prelim.length,
    toApprove,
    needsReview,
    ongoing,
    missingTime: opts.missingTime ?? 0,
    monthEnded: opts.monthEnded,
    locked: opts.locked,
  };
  let step: MonthStep;
  if (opts.locked) step = "LOCKED";
  else if (p.total === 0 && p.missingTime === 0) step = "EMPTY";
  else if (toApprove > 0) step = "APPROVE";
  else if (needsReview > 0 || ongoing > 0) step = "REVIEW";
  else if (p.missingTime > 0) step = "MISSING_TIME";
  else if (!opts.monthEnded) step = "WAIT_MONTH_END";
  else step = "LOCK";
  return { ...p, step };
}
