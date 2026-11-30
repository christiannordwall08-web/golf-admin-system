import type { DbClient, PrismaClient } from "@/server/db-client";
import { writeAudit } from "@/server/audit";
import { type SessionContext, type UserRole, canUseAudience } from "@/domain/roles";
import { LOCKOUT_MINUTES, MAX_FAILED_LOGINS } from "./constants";
import { getDummyHash, verifyPassword } from "./password";
import { MissingAppSecretError, signChallenge, verifyChallenge } from "./totp";
import { checkSecondFactor, registerFailedSecondFactor } from "@/server/services/two-factor";

export type LoginResult =
  | { ok: true; user: { id: string; role: UserRole }; context: SessionContext }
  /** Lösenordet stämde och kontot har tvåfaktor: fortsätt med `completeSecondFactor` och den signerade utmaningen. Ingen session finns än. */
  | { ok: false; reason: "SECOND_FACTOR"; challenge: string }
  /** Kontot har tvåfaktor men servern saknar APP_SECRET: inloggningen vägras hellre än att hoppa över tvåfaktorn. */
  | { ok: false; reason: "TWO_FACTOR_UNAVAILABLE" }
  /** WRONG_AUDIENCE visas bara efter att lösenordet stämt: kontot är giltigt men får inte använda just den här inloggningen. */
  | { ok: false; reason: "INVALID" | "LOCKED" | "WRONG_AUDIENCE" };

/** Svar för kodsteget: samma som LoginResult, plus att utmaningen kan ha gått ut. */
export type SecondFactorResult = LoginResult | { ok: false; reason: "EXPIRED" };

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Kontrollerar inloggningsuppgifter. Utan Next.js-beroenden så att den kan testas direkt
 * mot databasen. Anroparen skapar sessionen vid ok:true.
 *
 * - Två inloggningar: `audience` ADMIN kräver rollen ADMIN, EMPLOYEE kräver minst en aktiv anställning.
 * - Samma svar för okänd användare, fel lösenord och inaktiverat konto (ingen kontoavslöjande).
 * - Konto spärras LOCKOUT_MINUTES minuter efter MAX_FAILED_LOGINS felaktiga försök i rad.
 * - Alla utfall loggas i revisionsloggen (utan lösenord och utan angiven e-post).
 */
export async function authenticate(
  db: DbClient,
  input: { email: string; password: string; audience: SessionContext; ipAddress?: string | null },
  now: Date = new Date(),
): Promise<LoginResult> {
  const email = normalizeEmail(input.email);
  const user = await db.user.findUnique({ where: { email } });

  if (!user || !user.isActive) {
    await verifyPassword(await getDummyHash(), input.password); // utjämna svarstid
    await writeAudit(db, {
      actorId: null,
      action: "LOGIN_FAILED",
      entityType: "User",
      entityId: user?.id,
      metadata: { reason: user ? "INACTIVE" : "UNKNOWN_USER", ip: input.ipAddress ?? null },
    });
    return { ok: false, reason: "INVALID" };
  }

  if (user.lockedUntil && user.lockedUntil > now) {
    await writeAudit(db, {
      actorId: null,
      action: "LOGIN_BLOCKED_LOCKED",
      entityType: "User",
      entityId: user.id,
      metadata: { ip: input.ipAddress ?? null },
    });
    return { ok: false, reason: "LOCKED" };
  }

  const valid = await verifyPassword(user.passwordHash, input.password);

  if (!valid) {
    const { failedLoginCount } = await db.user.update({
      where: { id: user.id },
      data: { failedLoginCount: { increment: 1 } },
      select: { failedLoginCount: true },
    });
    const lock = failedLoginCount >= MAX_FAILED_LOGINS;
    if (lock) {
      await db.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: 0,
          lockedUntil: new Date(now.getTime() + LOCKOUT_MINUTES * 60_000),
        },
      });
    }
    await writeAudit(db, {
      actorId: null,
      action: lock ? "LOGIN_LOCKED" : "LOGIN_FAILED",
      entityType: "User",
      entityId: user.id,
      metadata: { reason: "BAD_PASSWORD", ip: input.ipAddress ?? null },
    });
    return { ok: false, reason: lock ? "LOCKED" : "INVALID" };
  }

  // Lösenordet stämmer. Får kontot använda just den här inloggningen?
  const employmentCount = await db.employee.count({ where: { userId: user.id, status: "ACTIVE" } });
  if (!canUseAudience(user.role, input.audience, employmentCount)) {
    await writeAudit(db, {
      actorId: null,
      action: "LOGIN_WRONG_AUDIENCE",
      entityType: "User",
      entityId: user.id,
      metadata: { audience: input.audience, ip: input.ipAddress ?? null },
    });
    return { ok: false, reason: "WRONG_AUDIENCE" };
  }

  // Tvåfaktor gäller admininloggningen. Lösenordet räcker då inte: ingen session skapas och felräknaren nollställs inte
  // (fel kod i nästa steg räknas som felaktig inloggning).
  if (input.audience === "ADMIN" && user.totpEnabledAt) {
    let challenge: string;
    try {
      challenge = signChallenge({ userId: user.id, audience: input.audience }, now);
    } catch (e) {
      if (e instanceof MissingAppSecretError) return { ok: false, reason: "TWO_FACTOR_UNAVAILABLE" };
      throw e;
    }
    await writeAudit(db, { actorId: null, action: "LOGIN_PASSWORD_OK_AWAITING_SECOND_FACTOR", entityType: "User", entityId: user.id, metadata: { ip: input.ipAddress ?? null } });
    return { ok: false, reason: "SECOND_FACTOR", challenge };
  }

  return finishLogin(db, user, input.audience, input.ipAddress, now);
}

async function finishLogin(
  db: DbClient,
  user: { id: string; role: UserRole },
  audience: SessionContext,
  ipAddress: string | null | undefined,
  now: Date,
  secondFactor?: "TOTP" | "RECOVERY",
): Promise<LoginResult> {
  await db.user.update({
    where: { id: user.id },
    data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now },
  });
  await writeAudit(db, {
    actorId: user.id,
    action: "LOGIN_SUCCESS",
    entityType: "User",
    entityId: user.id,
    metadata: { audience, ip: ipAddress ?? null, ...(secondFactor ? { secondFactor } : {}) },
  });
  return { ok: true, user: { id: user.id, role: user.role }, context: audience };
}

/**
 * Andra steget: en kod från autentiseringsappen eller en återställningskod, tillsammans med den signerade utmaningen från
 * lösenordssteget (går ut efter 5 minuter). Fel kod räknas som felaktig inloggning och kontot spärras efter fem.
 */
export async function completeSecondFactor(
  prisma: PrismaClient,
  input: { challenge: string; code: string; ipAddress?: string | null },
  now: Date = new Date(),
): Promise<SecondFactorResult> {
  let ch: ReturnType<typeof verifyChallenge>;
  try {
    ch = verifyChallenge(input.challenge, now);
  } catch (e) {
    if (e instanceof MissingAppSecretError) return { ok: false, reason: "TWO_FACTOR_UNAVAILABLE" };
    throw e;
  }
  if (!ch) return { ok: false, reason: "EXPIRED" };
  const user = await prisma.user.findUnique({ where: { id: ch.userId } });
  if (!user || !user.isActive || !user.totpEnabledAt) return { ok: false, reason: "INVALID" };
  if (user.lockedUntil && user.lockedUntil > now) {
    await writeAudit(prisma, { actorId: null, action: "LOGIN_BLOCKED_LOCKED", entityType: "User", entityId: user.id, metadata: { ip: input.ipAddress ?? null } });
    return { ok: false, reason: "LOCKED" };
  }
  const how = await checkSecondFactor(prisma, user.id, input.code, now);
  if (!how) {
    const locked = await registerFailedSecondFactor(prisma, user.id, now);
    return { ok: false, reason: locked ? "LOCKED" : "INVALID" };
  }
  return finishLogin(prisma, user, ch.audience, input.ipAddress, now, how);
}
