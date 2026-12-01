import { can } from "@/domain/roles";
import type { DbClient } from "@/server/db-client";
import { ForbiddenError } from "@/server/errors";
import type { Actor } from "@/server/services/pay-rates";

export type AuditRow = {
  id: string;
  at: Date;
  /** Vem som gjorde det: personalregistrets namn, annars kontots namn eller e-post. Null = systemet. */
  actor: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  details: unknown;
};

export const AUDIT_PAGE_SIZE = 50;

/**
 * Revisionsloggen (bara Admin, `audit:read`), nyast först med bläddring. Loggen skrivs append-only och innehåller aldrig lösenord
 * eller koder. `before` och `after` visas som de sparades.
 */
export async function listAuditLog(
  db: DbClient,
  actor: Actor,
  input: { from?: Date; to?: Date; action?: string; actorId?: string; entityId?: string; before?: Date },
): Promise<{ rows: AuditRow[]; nextBefore: Date | null; actions: string[] }> {
  if (!can(actor.role, "audit:read")) throw new ForbiddenError();
  const where = {
    ...(input.action ? { action: input.action } : {}),
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.entityId ? { entityId: input.entityId } : {}),
    createdAt: {
      ...(input.from ? { gte: input.from } : {}),
      ...(input.to ? { lt: input.to } : {}),
      ...(input.before ? { lt: input.before } : {}),
    },
  };
  const [items, actions] = await Promise.all([
    db.auditLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: AUDIT_PAGE_SIZE + 1,
      include: { actor: { select: { name: true, email: true, employees: { select: { firstName: true, lastName: true }, take: 1 } } } },
    }),
    db.auditLog.findMany({ distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } }),
  ]);
  const page = items.slice(0, AUDIT_PAGE_SIZE);
  return {
    rows: page.map((r) => ({
      id: r.id,
      at: r.createdAt,
      actor: r.actor ? (r.actor.employees[0] ? `${r.actor.employees[0].firstName} ${r.actor.employees[0].lastName}`.trim() : (r.actor.name ?? r.actor.email)) : null,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      details: r.before || r.after || r.metadata ? { before: r.before ?? undefined, after: r.after ?? undefined, metadata: r.metadata ?? undefined } : null,
    })),
    nextBefore: items.length > AUDIT_PAGE_SIZE ? page[page.length - 1].createdAt : null,
    actions: actions.map((a) => a.action),
  };
}
