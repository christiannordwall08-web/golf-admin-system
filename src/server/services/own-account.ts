import { z } from "zod";
import { writeAudit } from "@/server/audit";
import { LOCKOUT_MINUTES, MAX_FAILED_LOGINS } from "@/server/auth/constants";
import { hashPassword, validatePasswordStrength, verifyPassword } from "@/server/auth/password";
import type { PrismaClient } from "@/server/db-client";
import { NotFoundError, ValidationError } from "@/server/errors";

/**
 * Den inloggades eget konto. Alla får byta sitt eget lösenord (den personliga koden är bara ett startlösenord).
 * Nuvarande lösenord krävs, felaktiga försök räknas som felaktiga inloggningar (samma spärr), och alla ANDRA inloggningar avslutas.
 */
const schema = z.object({ current: z.string().min(1, "Ange ditt nuvarande lösenord."), next: z.string(), confirm: z.string() });

export async function changeOwnPassword(
  db: PrismaClient,
  who: { userId: string; sessionId: string },
  raw: { current: string; next: string; confirm: string },
  now: Date = new Date(),
): Promise<void> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Fyll i alla fält.");
  const { current, next, confirm } = parsed.data;
  const user = await db.user.findUnique({ where: { id: who.userId }, select: { id: true, passwordHash: true, failedLoginCount: true, lockedUntil: true } });
  if (!user) throw new NotFoundError("Kontot finns inte.");
  if (user.lockedUntil && user.lockedUntil > now) throw new ValidationError("För många felaktiga försök. Vänta en stund och försök igen.");

  if (!(await verifyPassword(user.passwordHash, current))) {
    const failed = user.failedLoginCount + 1;
    await db.user.update({
      where: { id: user.id },
      data: { failedLoginCount: failed, ...(failed >= MAX_FAILED_LOGINS ? { lockedUntil: new Date(now.getTime() + LOCKOUT_MINUTES * 60_000) } : {}) },
    });
    await writeAudit(db, { actorId: user.id, action: "PASSWORD_CHANGE_FAILED", entityType: "User", entityId: user.id });
    throw new ValidationError("Nuvarande lösenord stämmer inte.");
  }
  const weak = validatePasswordStrength(next);
  if (weak) throw new ValidationError(weak);
  if (next === current) throw new ValidationError("Det nya lösenordet måste skilja sig från det nuvarande.");
  if (next !== confirm) throw new ValidationError("De två nya lösenorden är inte lika.");

  const passwordHash = await hashPassword(next);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash, failedLoginCount: 0, lockedUntil: null } });
    await tx.session.deleteMany({ where: { userId: user.id, NOT: { id: who.sessionId } } });
    await writeAudit(tx, { actorId: user.id, action: "PASSWORD_CHANGED", entityType: "User", entityId: user.id });
  });
}
