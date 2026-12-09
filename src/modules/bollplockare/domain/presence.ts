import { addDaysToDateString, stockholmDateOf } from "@/domain/time";

/**
 * Vilka pass vittneskontrollen gäller: startade sedan i går och pågår fortfarande, eller avslutades för högst 12 timmar sedan.
 * Samma gräns används för listan som golfshopens personal ser och för vad de får sätta (en golfshopsanställd kan inte märka
 * gamla pass, bara de hen faktiskt kan ha sett på rangen).
 */
export const PRESENCE_RECENT_HOURS = 12;

export function presenceWindow(now: Date): { startedSince: Date; endedSince: Date } {
  return {
    startedSince: new Date(`${addDaysToDateString(stockholmDateOf(now), -1)}T00:00:00Z`),
    endedSince: new Date(now.getTime() - PRESENCE_RECENT_HOURS * 3_600_000),
  };
}

export function isInPresenceWindow(entry: { startedAt: Date | null; endedAt: Date | null }, now: Date): boolean {
  if (!entry.startedAt) return false;
  const w = presenceWindow(now);
  if (entry.startedAt < w.startedSince || entry.startedAt > now) return false;
  return entry.endedAt === null || entry.endedAt >= w.endedSince;
}
