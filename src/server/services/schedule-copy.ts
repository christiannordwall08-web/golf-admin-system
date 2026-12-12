import { z } from "zod";
import { type WorkCategory, can } from "@/domain/roles";
import { addDaysToDateString, dateStringToDbDate, localTimeOf, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { PrismaClient } from "@/server/db-client";
import { AppError, ForbiddenError, ValidationError } from "@/server/errors";
import { createShift } from "./shifts";
import type { Actor } from "./pay-rates";

/**
 * Kopierar pass från ett datumintervall till ett annat (till exempel en vecka eller en månad framåt). Varje pass skapas som ett
 * vanligt nytt pass med samma regler som när Admin skapar det för hand: dubbelbokningar, stängda dagar och datum som redan
 * varit hoppas över med en förklaring, och inget stoppar de övriga. Kopiorna är utkast om man inte väljer att publicera.
 */
export const MAX_COPY_DAYS = 62;

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ange datum som ÅÅÅÅ-MM-DD.");
const schema = z.object({ category: z.enum(["GOLFSHOP", "BOLLPLOCKARE"]), from: dateStr, to: dateStr, targetStart: dateStr, publish: z.boolean() });

const dayNumber = (d: string) => Math.round(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000);

/**
 * Hur många dagar kopian flyttas: alltid hela veckor, så att varje pass behåller sin veckodag (ett pass på en måndag blir ett pass på en måndag).
 * Närmaste hela vecka till vald start, men aldrig så kort att målet överlappar källan. Om valt datum inte ligger på samma veckodag flyttas alltså kopian lite.
 */
export function weekAlignedOffset(from: string, to: string, targetStart: string): number {
  const days = dayNumber(to) - dayNumber(from) + 1;
  const raw = dayNumber(targetStart) - dayNumber(from);
  if (raw === 0) return 0;
  const sign = raw < 0 ? -1 : 1;
  const nearest = Math.round(Math.abs(raw) / 7) * 7;
  return sign * Math.max(nearest, Math.ceil(days / 7) * 7);
}

export type CopyResult = { created: number; skipped: { who: string; date: string; reason: string }[] };

export async function copyShifts(
  db: PrismaClient,
  actor: Actor,
  raw: { category: WorkCategory; from: string; to: string; targetStart: string; publish?: boolean },
  now: Date = new Date(),
): Promise<CopyResult> {
  if (!can(actor.role, "schedule:write")) throw new ForbiddenError("Endast Admin får ändra schemat.");
  const parsed = schema.safeParse({ ...raw, publish: raw.publish ?? false });
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Ogiltiga uppgifter.");
  const { category, from, to, targetStart, publish } = parsed.data;
  if (publish && !can(actor.role, "schedule:publish")) throw new ForbiddenError("Endast Admin får publicera.");
  const days = dayNumber(to) - dayNumber(from) + 1;
  if (days < 1) throw new ValidationError("Slutdatum måste vara samma dag eller efter startdatum.");
  if (days > MAX_COPY_DAYS) throw new ValidationError(`Du kan kopiera högst ${MAX_COPY_DAYS} dagar åt gången.`);
  if (dayNumber(targetStart) - dayNumber(from) === 0) throw new ValidationError("Målet är samma period som källan.");
  const offset = weekAlignedOffset(from, to, targetStart); // hela veckor: veckodagen behålls
  if (Math.abs(offset) < days) throw new ValidationError("Målperioden överlappar källperioden. Välj en start efter slutet (eller före början) på det du kopierar.");

  const source = await db.shift.findMany({
    where: {
      category,
      localDate: { gte: dateStringToDbDate(from), lte: dateStringToDbDate(to) },
      cancelledAt: null,
      workStatus: { notIn: ["CANCELLED", "ABSENT"] },
      assignedEmployee: { status: "ACTIVE" },
    },
    include: { assignedEmployee: { select: { firstName: true, lastName: true } } },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
  });

  const skipped: CopyResult["skipped"] = [];
  let created = 0;
  for (const s of source) {
    const date = addDaysToDateString(stockholmDateOf(s.startsAt), offset);
    const who = `${s.assignedEmployee.firstName} ${s.assignedEmployee.lastName}`.trim();
    try {
      const r = await createShift(db, actor, {
        employeeId: s.assignedEmployeeId,
        date,
        from: localTimeOf(s.startsAt),
        to: localTimeOf(s.endsAt),
        endsNextDay: stockholmDateOf(s.endsAt) !== stockholmDateOf(s.startsAt),
        notes: s.notes,
        publish,
        confirmWarnings: false, // datum som redan varit och andra varningar hoppas över i stället för att skapas
        now,
      });
      if (r.ok) created++;
      else skipped.push({ who, date, reason: r.issues[0]?.message ?? "Passet kunde inte skapas." });
    } catch (e) {
      if (e instanceof AppError) skipped.push({ who, date, reason: e.message });
      else throw e;
    }
  }
  await writeAudit(db, { actorId: actor.id, action: "SCHEDULE_COPIED", entityType: "Schedule", metadata: { category, from, to, targetStart, publish, created, skipped: skipped.length } });
  return { created, skipped };
}
