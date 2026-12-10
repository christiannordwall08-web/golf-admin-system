import type { DbClient } from "@/server/db-client";

/**
 * En person kan ha flera anställningar (golfshop och bollplockare), en `Employee`-rad per arbetsgrupp med samma `userId`.
 * Krockar och ledighet gäller PERSONEN, inte anställningen: samma människa kan inte stå i butiken och plocka bollar
 * samtidigt, och en semester gäller alla jobb. Anställningar utan konto (inget `userId`) räknas bara som sig själva.
 *
 * Returnerar för varje begärd anställning alla anställnings-id som hör till samma person (inklusive den själv).
 */
export async function employmentsOfSamePerson(db: DbClient, employeeIds: readonly string[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>(employeeIds.map((id) => [id, [id]]));
  if (employeeIds.length === 0) return result;
  const requested = await db.employee.findMany({ where: { id: { in: [...new Set(employeeIds)] } }, select: { id: true, userId: true } });
  const userIds = [...new Set(requested.flatMap((e) => (e.userId ? [e.userId] : [])))];
  if (userIds.length === 0) return result;
  const siblings = await db.employee.findMany({ where: { userId: { in: userIds } }, select: { id: true, userId: true } });
  const byUser = new Map<string, string[]>();
  for (const s of siblings) if (s.userId) byUser.set(s.userId, [...(byUser.get(s.userId) ?? []), s.id]);
  for (const e of requested) if (e.userId) result.set(e.id, byUser.get(e.userId) ?? [e.id]);
  return result;
}

/** Alla anställnings-id för samma person som `employeeId` (minst den själv). */
export async function employmentIdsOfPerson(db: DbClient, employeeId: string): Promise<string[]> {
  return (await employmentsOfSamePerson(db, [employeeId])).get(employeeId) ?? [employeeId];
}
