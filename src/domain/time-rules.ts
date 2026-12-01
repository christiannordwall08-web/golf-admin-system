/**
 * Regler för tidsregistrering. Rena funktioner.
 * Obetald rast: pass på minst `breakAfterMinutes` får `breakMinutes` avdraget. 0 i någon av dem = ingen automatisk rast.
 * Regeln gäller bara när golfshopens tid registreras från schemat. Redan registrerad tid ändras aldrig av en ny regel,
 * och Admin kan alltid ändra rasten för ett enskilt pass.
 */
export type TimeRules = { breakAfterMinutes: number; breakMinutes: number };

export const NO_RULES: TimeRules = { breakAfterMinutes: 0, breakMinutes: 0 };

/** Hur många minuters obetald rast ett pass på `scheduledMinutes` får. Aldrig så mycket att passet blir tomt. */
export function unpaidBreakFor(scheduledMinutes: number, rules: TimeRules): number {
  if (rules.breakAfterMinutes <= 0 || rules.breakMinutes <= 0) return 0;
  if (scheduledMinutes < rules.breakAfterMinutes) return 0;
  return Math.max(0, Math.min(rules.breakMinutes, scheduledMinutes - 1));
}

/** Tid utöver schemat i minuter. Bara pass med fast schema har övertid: bollplockare har ingen schemalagd sluttid. */
export function overtimeOf(registeredMinutes: number, scheduledMinutes: number, hasFixedSchedule: boolean): number {
  return hasFixedSchedule ? Math.max(0, registeredMinutes - scheduledMinutes) : 0;
}

export function validateTimeRules(r: TimeRules): string | null {
  if (!Number.isInteger(r.breakAfterMinutes) || r.breakAfterMinutes < 0 || r.breakAfterMinutes > 1440) return "Ange efter hur många minuter rasten dras av (0–1440).";
  if (!Number.isInteger(r.breakMinutes) || r.breakMinutes < 0 || r.breakMinutes > 240) return "Ange rastens längd i minuter (0–240).";
  if ((r.breakAfterMinutes === 0) !== (r.breakMinutes === 0)) return "Fyll i både efter hur långt pass och hur lång rast, eller lämna båda på 0.";
  return null;
}
