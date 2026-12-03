import { createHash, randomBytes } from "node:crypto";
import { can } from "@/domain/roles";
import { writeAudit } from "@/server/audit";
import type { PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import type { Actor } from "./pay-rates";

/**
 * Personlig inloggningslapp. Admin skriver ut en QR-kod åt EN person (t.ex. en bollplockare som inte har egen e-post eller glömt koden).
 * När personen scannar den och trycker "Logga in" blir mobilen inloggad som just den personen.
 *
 * Säkerhet:
 *  - Koden är slumpad (192 bit) och visas bara EN gång. I databasen finns bara SHA-256 av den.
 *  - Den gäller en gång och i LOGIN_SLIP_DAYS dagar. En ny lapp gör den förra ogiltig.
 *  - Aldrig för administratörer (de loggar in med lösenord och tvåfaktor), aldrig för inaktiva konton.
 *  - Ett spärrat konto kan inte logga in med lappen heller.
 *  - Att bara öppna länken loggar inte in: personen måste trycka på knappen (förhandsvisningar i mejl/chatt använder därför inte upp lappen).
 */
export const LOGIN_SLIP_DAYS = 3;

const hashSlip = (token: string) => createHash("sha256").update(token).digest("hex");
export const LOGIN_SLIP_BAD = "Lappen fungerar inte längre. Be admin om en ny.";

export async function createLoginSlip(
  db: PrismaClient,
  actor: Actor,
  employeeId: string,
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date; firstName: string; fullName: string }> {
  if (!can(actor.role, "employees:write")) throw new ForbiddenError("Endast Admin får skapa inloggningslappar.");
  const e = await db.employee.findUnique({
    where: { id: employeeId },
    select: { firstName: true, lastName: true, status: true, user: { select: { id: true, role: true, isActive: true } } },
  });
  if (!e) throw new NotFoundError("Personen finns inte.");
  if (!e.user) throw new ValidationError("Personen har inget konto än. Skapa ett konto först.");
  if (e.status !== "ACTIVE" || !e.user.isActive) throw new ValidationError("Personen är inte aktiv och kan inte få en lapp.");
  if (e.user.role === "ADMIN") throw new ValidationError("Administratörer loggar in med lösenord. De får ingen lapp.");

  const token = randomBytes(24).toString("base64url"); // 32 tecken
  const expiresAt = new Date(now.getTime() + LOGIN_SLIP_DAYS * 24 * 3_600_000);
  const userId = e.user.id;
  await db.$transaction(async (tx) => {
    await tx.loginSlip.updateMany({ where: { userId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    const slip = await tx.loginSlip.create({ data: { userId, tokenHash: hashSlip(token), createdById: actor.id, createdAt: now, expiresAt } });
    await writeAudit(tx, { actorId: actor.id, action: "LOGIN_SLIP_CREATED", entityType: "LoginSlip", entityId: slip.id, metadata: { employeeId } });
  });
  return { token, expiresAt, firstName: e.firstName, fullName: `${e.firstName} ${e.lastName}`.trim() };
}

/** Gör alla oanvända lappar för kontot ogiltiga (t.ex. när koden byts eller personen slutar). */
export async function revokeLoginSlips(db: Pick<PrismaClient, "loginSlip">, userId: string, now: Date = new Date()): Promise<number> {
  const r = await db.loginSlip.updateMany({ where: { userId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
  return r.count;
}

function validNow(now: Date) {
  return { usedAt: null, revokedAt: null, expiresAt: { gt: now } } as const;
}

/** Visar vem lappen gäller, utan att använda upp den. Null om den inte fungerar. */
export async function peekLoginSlip(db: PrismaClient, token: string, now: Date = new Date()): Promise<{ firstName: string } | null> {
  if (typeof token !== "string" || token.length < 16 || token.length > 64) return null;
  const slip = await db.loginSlip.findFirst({
    where: { tokenHash: hashSlip(token), ...validNow(now) },
    select: { user: { select: { isActive: true, lockedUntil: true, employees: { where: { status: "ACTIVE" }, select: { firstName: true }, take: 1 } } } },
  });
  const u = slip?.user;
  if (!u || !u.isActive || (u.lockedUntil && u.lockedUntil > now) || u.employees.length === 0) return null;
  return { firstName: u.employees[0].firstName };
}

/** Använder lappen (en gång). Ger kontot som ska loggas in, eller kastar ett begripligt fel. */
export async function redeemLoginSlip(
  db: PrismaClient,
  token: string,
  meta: { ipAddress?: string | null } = {},
  now: Date = new Date(),
): Promise<{ userId: string; role: "ADMIN" | "GOLFSHOP" | "BOLLPLOCKARE"; categories: ("GOLFSHOP" | "BOLLPLOCKARE")[] }> {
  if (typeof token !== "string" || token.length < 16 || token.length > 64) throw new ValidationError(LOGIN_SLIP_BAD);
  return db.$transaction(async (tx) => {
    // Atomärt: bara ett anrop kan använda lappen.
    const claimed = await tx.loginSlip.updateMany({ where: { tokenHash: hashSlip(token), ...validNow(now) }, data: { usedAt: now } });
    if (claimed.count !== 1) throw new ValidationError(LOGIN_SLIP_BAD);
    const slip = await tx.loginSlip.findUniqueOrThrow({
      where: { tokenHash: hashSlip(token) },
      select: { id: true, user: { select: { id: true, role: true, isActive: true, lockedUntil: true, employees: { where: { status: "ACTIVE" }, select: { category: true } } } } },
    });
    const u = slip.user;
    if (!u.isActive || u.role === "ADMIN" || u.employees.length === 0 || (u.lockedUntil && u.lockedUntil > now)) throw new ValidationError(LOGIN_SLIP_BAD);
    await tx.user.update({ where: { id: u.id }, data: { lastLoginAt: now } });
    await writeAudit(tx, { actorId: u.id, action: "LOGIN_SLIP_USED", entityType: "LoginSlip", entityId: slip.id, metadata: { ip: meta.ipAddress ?? null } });
    return { userId: u.id, role: u.role, categories: u.employees.map((x) => x.category) };
  });
}
