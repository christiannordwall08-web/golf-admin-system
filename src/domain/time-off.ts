/**
 * Vad som händer med ett pass när en ledighet godkänns med "lägg ut passen" (se `releaseShiftsForTimeOff`).
 * Samma regel används när Admin ser kryssrutan och när passen faktiskt släpps, så att texten alltid stämmer.
 *
 *  - RELEASE:      publicerat pass som inte börjat och saknar tidsregistrering → ställs in och läggs ut som ledigt pass.
 *  - REMOVE_DRAFT: utkast som inte börjat → ställs bara in (schemat är inte klart, Admin planerar om).
 *  - KEEP:         pass som redan börjat eller har tidsregistrering rörs aldrig (Admin ordnar dem själv).
 */
export type TimeOffShiftOutcome = "RELEASE" | "REMOVE_DRAFT" | "KEEP";

export function timeOffShiftOutcome(
  shift: { startsAt: Date; publicationStatus: "DRAFT" | "PUBLISHED"; hasTimeEntry: boolean },
  now: Date,
): TimeOffShiftOutcome {
  if (shift.hasTimeEntry || shift.startsAt.getTime() <= now.getTime()) return "KEEP";
  return shift.publicationStatus === "PUBLISHED" ? "RELEASE" : "REMOVE_DRAFT";
}

export type ReleaseSummary = { release: number; removeDraft: number; keep: number };

export function summarizeTimeOffShifts(outcomes: readonly TimeOffShiftOutcome[]): ReleaseSummary {
  return {
    release: outcomes.filter((o) => o === "RELEASE").length,
    removeDraft: outcomes.filter((o) => o === "REMOVE_DRAFT").length,
    keep: outcomes.filter((o) => o === "KEEP").length,
  };
}

const passText = (n: number) => (n === 1 ? "1 pass" : `${n} pass`);

/** Kryssrutans text: säger exakt vad som händer med varje sorts pass. null = inget att släppa (ingen kryssruta). */
export function releaseCheckboxText(s: ReleaseSummary): string | null {
  const parts: string[] = [];
  if (s.release > 0) parts.push(`${passText(s.release)} tas bort ur personens schema och läggs ut som ${s.release === 1 ? "ledigt pass" : "lediga pass"}`);
  if (s.removeDraft > 0) parts.push(`${s.removeDraft === 1 ? "1 utkast" : `${s.removeDraft} utkast`} tas bort`);
  if (parts.length === 0) return null;
  return `När jag godkänner: ${parts.join(", och ")}.`;
}

/** Pass som systemet inte rör (redan börjat eller har tid registrerad). null = inga sådana. */
export function keptShiftsText(s: ReleaseSummary): string | null {
  if (s.keep === 0) return null;
  return `${passText(s.keep)} har redan börjat eller har tid registrerad och rörs inte. Ordna ${s.keep === 1 ? "det" : "dem"} i schemat.`;
}
