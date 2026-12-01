import { type TimeRules, NO_RULES, validateTimeRules } from "@/domain/time-rules";
import { can } from "@/domain/roles";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, ValidationError } from "@/server/errors";
import type { Actor } from "./pay-rates";

/** Regler för tidsregistrering (obetald rast). En rad i databasen. Utan rad gäller inga regler: inget ändras av sig självt. */
export async function getTimeRules(db: DbClient): Promise<TimeRules> {
  const r = await db.timeRules.findUnique({ where: { id: "default" } });
  return r ? { breakAfterMinutes: r.breakAfterMinutes, breakMinutes: r.breakMinutes } : NO_RULES;
}

/** Admin ändrar reglerna. Gäller pass som registreras efter ändringen; redan registrerad tid ändras aldrig. */
export async function updateTimeRules(db: PrismaClient, actor: Actor, input: TimeRules): Promise<TimeRules> {
  if (!can(actor.role, "worktime:approve")) throw new ForbiddenError("Endast Admin får ändra reglerna för tidsregistrering.");
  const problem = validateTimeRules(input);
  if (problem) throw new ValidationError(problem);
  const before = await getTimeRules(db);
  await db.$transaction(async (tx) => {
    await tx.timeRules.upsert({
      where: { id: "default" },
      create: { id: "default", breakAfterMinutes: input.breakAfterMinutes, breakMinutes: input.breakMinutes, updatedById: actor.id },
      update: { breakAfterMinutes: input.breakAfterMinutes, breakMinutes: input.breakMinutes, updatedById: actor.id },
    });
    await writeAudit(tx, { actorId: actor.id, action: "TIME_RULES_CHANGED", entityType: "TimeRules", entityId: "default", before, after: input });
  });
  return input;
}
