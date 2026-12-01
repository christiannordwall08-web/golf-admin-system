import { stockholmDateOf } from "./time";

/**
 * Schemats läge för en månad och en grupp, i sex enkla steg. Rena funktioner utan databas.
 * Läget räknas ut från passens egna status (inget extra tillstånd att hålla i synk), förutom "Slutgiltigt" som Admin sätter själv.
 */
export type ScheduleFlowStatus = "EMPTY" | "DRAFT" | "SENT" | "WAITING" | "CHANGE_REQUESTED" | "APPROVED" | "FINAL";

export const SCHEDULE_FLOW_LABEL: Record<ScheduleFlowStatus, string> = {
  EMPTY: "Inget schema än",
  DRAFT: "Utkast",
  SENT: "Skickat för godkännande",
  WAITING: "Väntar på svar",
  CHANGE_REQUESTED: "Ändring begärd",
  APPROVED: "Godkänt",
  FINAL: "Slutgiltigt schema",
};

/** En mening om vad som händer nu och vad Admin kan göra. */
export const SCHEDULE_FLOW_HELP: Record<ScheduleFlowStatus, string> = {
  EMPTY: "Lägg in pass för att börja.",
  DRAFT: "Personalen ser inte schemat än. Publicera när det är klart.",
  SENT: "Schemat är skickat. Ingen har svarat än.",
  WAITING: "Några har svarat, andra inte. Du kan skicka en påminnelse.",
  CHANGE_REQUESTED: "Någon har bett om en ändring. Se passbyten.",
  APPROVED: "Alla har godkänt. Fastställ schemat när du är nöjd.",
  FINAL: "Schemat är fastställt.",
};

export type ScheduleCounts = {
  /** Pass som inte publicerats (ej inställda). */
  draft: number;
  /** Publicerade pass som väntar på den anställdas svar. */
  pending: number;
  /** Godkända pass (även efter byte). */
  approved: number;
  changeRequested: number;
};

export function scheduleFlowStatus(c: ScheduleCounts, finalized: boolean): ScheduleFlowStatus {
  const published = c.pending + c.approved + c.changeRequested;
  if (published + c.draft === 0) return "EMPTY";
  if (published === 0) return "DRAFT";
  // Admin har bestämt: obesvarade pass hindrar inte (men utkast och begärda ändringar gör det).
  if (finalized && c.draft === 0 && c.changeRequested === 0) return "FINAL";
  if (c.changeRequested > 0) return "CHANGE_REQUESTED";
  if (c.pending === published) return "SENT";
  if (c.pending > 0) return "WAITING";
  return "APPROVED";
}

/** Nästa månad som ska ha ett schema ute, och hur bråttom det är. Schemat ska skickas ut omkring den 15:e. */
export type PublishDue = { year: number; month: number; stage: "SOON" | "DUE" | "LATE" };

export const PUBLISH_REMINDER_FROM_DAY = 10;
export const PUBLISH_TARGET_DAY = 15;

/**
 * Från och med den 10:e i en månad ska schemat för nästa månad börja närma sig utskick (SOON), den 15:e är målet (DUE)
 * och efter den 15:e är det sent (LATE). Före den 10:e returneras null.
 */
export function publishDue(now: Date): PublishDue | null {
  const today = stockholmDateOf(now);
  const [y, m, d] = today.split("-").map(Number);
  if (d < PUBLISH_REMINDER_FROM_DAY) return null;
  const next = m === 12 ? { year: y + 1, month: 1 } : { year: y, month: m + 1 };
  return { ...next, stage: d < PUBLISH_TARGET_DAY ? "SOON" : d === PUBLISH_TARGET_DAY ? "DUE" : "LATE" };
}

/** Hur många dygn mellan påminnelser till den som inte svarat, och högst hur många totalt per schema. */
export const REMINDER_EVERY_HOURS = 48;
export const MAX_REMINDERS_PER_SCHEDULE = 3;
/** Första påminnelsen kommer först när schemat varit ute så här länge. */
export const FIRST_REMINDER_AFTER_HOURS = 48;
