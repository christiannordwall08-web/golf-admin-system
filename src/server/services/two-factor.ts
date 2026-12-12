import { can } from "@/domain/roles";
import { writeAudit } from "@/server/audit";
import { LOCKOUT_MINUTES, MAX_FAILED_LOGINS } from "@/server/auth/constants";
import { verifyPassword } from "@/server/auth/password";
import { revokeAllUserSessions } from "@/server/auth/session-store";
import {
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  groupSecret,
  hashRecoveryCode,
  otpauthUri,
  verifyTotp,
} from "@/server/auth/totp";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import type { Actor } from "./pay-rates";

/**
 * Tvåfaktorsinloggning för administratörer (TOTP). Se src/server/auth/totp.ts.
 *
 *  - Aktiveras av administratören själv: hemligheten visas en gång, aktiveras först när en riktig kod från appen bekräftats,
 *    och då visas 10 återställningskoder (en gång).
 *  - Gäller admininloggningen. Fel kod räknas som felaktig inloggning (samma spärr).
 *  - Förlorad telefon: återställningskod, eller en annan administratör nollställer (alla personens inloggningar avslutas).
 */

const requireAdmin = (actor: Actor) => {
  if (!can(actor.role, "employees:write")) throw new ForbiddenError();
};

export type TwoFactorStatus = { enabled: boolean; enabledAt: Date | null; recoveryCodesLeft: number; setupPending: boolean };

export async function getTwoFactorStatus(db: DbClient, userId: string): Promise<TwoFactorStatus> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { totpEnabledAt: true, totpRecoveryHashes: true, totpPendingEnc: true } });
  if (!u) throw new NotFoundError("Kontot finns inte.");
  return { enabled: u.totpEnabledAt !== null, enabledAt: u.totpEnabledAt, recoveryCodesLeft: u.totpRecoveryHashes.length, setupPending: u.totpPendingEnc !== null };
}

/** Räknar ett felaktigt andra steg som ett felaktigt inloggningsförsök (samma spärr efter fem). Returnerar true om kontot nu är spärrat. */
export async function registerFailedSecondFactor(db: DbClient, userId: string, now: Date): Promise<boolean> {
  const { failedLoginCount } = await db.user.update({ where: { id: userId }, data: { failedLoginCount: { increment: 1 } }, select: { failedLoginCount: true } });
  const lock = failedLoginCount >= MAX_FAILED_LOGINS;
  if (lock) await db.user.update({ where: { id: userId }, data: { failedLoginCount: 0, lockedUntil: new Date(now.getTime() + LOCKOUT_MINUTES * 60_000) } });
  await writeAudit(db, { actorId: null, action: lock ? "LOGIN_LOCKED" : "LOGIN_FAILED", entityType: "User", entityId: userId, metadata: { reason: "BAD_SECOND_FACTOR" } });
  return lock;
}

/**
 * Kontrollerar andra steget: en kod från appen (varje kod bara en gång) eller en återställningskod (förbrukas).
 * Returnerar hur den godkändes, eller null.
 */
export async function checkSecondFactor(db: PrismaClient, userId: string, input: string, now: Date): Promise<"TOTP" | "RECOVERY" | null> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { totpSecretEnc: true, totpEnabledAt: true, totpLastStep: true, totpRecoveryHashes: true } });
  if (!u?.totpSecretEnc || !u.totpEnabledAt) return null;

  const step = verifyTotp(decryptSecret(u.totpSecretEnc), input, now, u.totpLastStep);
  if (step !== null) {
    // Atomärt: bara om steget fortfarande är nyare än det sparade (två samtidiga försök med samma kod ger ett lyckat).
    const { count } = await db.user.updateMany({ where: { id: userId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] }, data: { totpLastStep: step } });
    return count === 1 ? "TOTP" : null;
  }

  const hash = hashRecoveryCode(input);
  if (u.totpRecoveryHashes.includes(hash)) {
    // Förbruka koden atomärt: bara den som faktiskt tar bort hashen lyckas.
    const rows = await db.$executeRaw`UPDATE "User" SET "totpRecoveryHashes" = array_remove("totpRecoveryHashes", ${hash}) WHERE id = ${userId} AND ${hash} = ANY("totpRecoveryHashes")`;
    if (rows === 1) {
      await writeAudit(db, { actorId: userId, action: "TWO_FACTOR_RECOVERY_USED", entityType: "User", entityId: userId, metadata: { left: u.totpRecoveryHashes.length - 1 } });
      return "RECOVERY";
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Uppsättning
// ---------------------------------------------------------------------------------------------------------------------

export type TwoFactorSetup = { secret: string; secretGrouped: string; uri: string };

/**
 * Skapar en ny hemlighet (inte aktiv än). Kräver kontots lösenord: en kapad inloggning (eller en olåst dator) ska inte kunna
 * slå på tvåfaktor med angriparens telefon och därmed låsa ute ägaren. Fel lösenord räknas som felaktigt inloggningsförsök.
 * Den som redan har tvåfaktor måste stänga av den först.
 */
export async function startTwoFactorSetup(db: PrismaClient, userId: string, password: string, now: Date = new Date()): Promise<TwoFactorSetup> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, role: true, totpEnabledAt: true, passwordHash: true, lockedUntil: true } });
  if (!user) throw new NotFoundError("Kontot finns inte.");
  if (user.role !== "ADMIN") throw new ForbiddenError("Tvåfaktor är till för administratörer.");
  if (user.lockedUntil && user.lockedUntil > now) throw new ValidationError("För många felaktiga försök. Vänta en stund och försök igen.");
  if (!password || !(await verifyPassword(user.passwordHash, password))) {
    await registerFailedSecondFactor(db, userId, now);
    throw new ValidationError("Lösenordet stämmer inte. Skriv ditt lösenord för att slå på tvåfaktor.");
  }
  if (user.totpEnabledAt) throw new ValidationError("Tvåfaktor är redan på. Stäng av den först om du vill byta telefon.");
  const secret = generateTotpSecret();
  await db.user.update({ where: { id: userId }, data: { totpPendingEnc: encryptSecret(secret) } }); // kastar om APP_SECRET saknas i drift
  return { secret, secretGrouped: groupSecret(secret), uri: otpauthUri(user.email, secret) };
}

/** Visar uppsättningen igen (samma pågående hemlighet), t.ex. om sidan laddats om innan koden bekräftats. */
export async function getPendingSetup(db: DbClient, userId: string): Promise<TwoFactorSetup | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true, totpPendingEnc: true, totpEnabledAt: true } });
  if (!user?.totpPendingEnc || user.totpEnabledAt) return null;
  const secret = decryptSecret(user.totpPendingEnc);
  return { secret, secretGrouped: groupSecret(secret), uri: otpauthUri(user.email, secret) };
}

/** Bekräftar med en riktig kod från appen och aktiverar. Returnerar återställningskoderna (visas bara nu). */
export async function confirmTwoFactorSetup(db: PrismaClient, userId: string, code: string, now: Date = new Date()): Promise<{ recoveryCodes: string[] }> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, totpPendingEnc: true, totpEnabledAt: true } });
  if (!user) throw new NotFoundError("Kontot finns inte.");
  if (user.totpEnabledAt) throw new ValidationError("Tvåfaktor är redan på.");
  if (!user.totpPendingEnc) throw new ValidationError("Starta uppsättningen först.");
  const step = verifyTotp(decryptSecret(user.totpPendingEnc), code, now);
  if (step === null) throw new ValidationError("Koden stämmer inte. Kontrollera att telefonens klocka går rätt och försök med den nya koden.");
  const recoveryCodes = generateRecoveryCodes();
  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { totpSecretEnc: user.totpPendingEnc, totpPendingEnc: null, totpEnabledAt: now, totpLastStep: step, totpRecoveryHashes: recoveryCodes.map(hashRecoveryCode) },
    });
    await writeAudit(tx, { actorId: userId, action: "TWO_FACTOR_ENABLED", entityType: "User", entityId: userId });
  });
  return { recoveryCodes };
}

/** Avbryter en påbörjad uppsättning. */
export async function cancelTwoFactorSetup(db: PrismaClient, userId: string): Promise<void> {
  await db.user.update({ where: { id: userId }, data: { totpPendingEnc: null } });
}

// ---------------------------------------------------------------------------------------------------------------------
// Avstängning, nya återställningskoder och nollställning
// ---------------------------------------------------------------------------------------------------------------------

async function verifyOwnerProof(db: PrismaClient, userId: string, input: { password: string; code: string }, now: Date) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, passwordHash: true, lockedUntil: true, totpEnabledAt: true } });
  if (!user) throw new NotFoundError("Kontot finns inte.");
  if (!user.totpEnabledAt) throw new ValidationError("Tvåfaktor är inte på.");
  if (user.lockedUntil && user.lockedUntil > now) throw new ValidationError("För många felaktiga försök. Vänta en stund och försök igen.");
  // Både lösenord och en giltig kod krävs, och fel räknas som felaktiga inloggningsförsök.
  const passwordOk = await verifyPassword(user.passwordHash, input.password);
  const second = passwordOk ? await checkSecondFactor(db, userId, input.code, now) : null;
  if (!passwordOk || !second) {
    await registerFailedSecondFactor(db, userId, now);
    throw new ValidationError(passwordOk ? "Koden stämmer inte." : "Lösenordet stämmer inte.");
  }
}

/** Stänger av tvåfaktor. Kräver lösenord och en giltig kod (eller återställningskod). */
export async function disableTwoFactor(db: PrismaClient, userId: string, input: { password: string; code: string }, now: Date = new Date()): Promise<void> {
  await verifyOwnerProof(db, userId, input, now);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { totpSecretEnc: null, totpPendingEnc: null, totpEnabledAt: null, totpLastStep: null, totpRecoveryHashes: [] } });
    await writeAudit(tx, { actorId: userId, action: "TWO_FACTOR_DISABLED", entityType: "User", entityId: userId });
  });
}

/** Nya återställningskoder (de gamla slutar gälla). Kräver lösenord och en giltig kod. */
export async function regenerateRecoveryCodes(db: PrismaClient, userId: string, input: { password: string; code: string }, now: Date = new Date()): Promise<{ recoveryCodes: string[] }> {
  await verifyOwnerProof(db, userId, input, now);
  const recoveryCodes = generateRecoveryCodes();
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { totpRecoveryHashes: recoveryCodes.map(hashRecoveryCode) } });
    await writeAudit(tx, { actorId: userId, action: "TWO_FACTOR_CODES_REGENERATED", entityType: "User", entityId: userId });
  });
  return { recoveryCodes };
}

/**
 * En annan administratör nollställer tvåfaktorn för någon som tappat både telefon och återställningskoder.
 * Personens inloggningar avslutas, och hen kan sätta upp tvåfaktor på nytt efter nästa inloggning.
 */
export async function adminResetTwoFactor(db: PrismaClient, actor: Actor, targetUserId: string): Promise<void> {
  requireAdmin(actor);
  if (actor.id === targetUserId) throw new ValidationError("Du kan inte nollställa din egen tvåfaktor här. Använd Stäng av under Mitt konto.");
  const target = await db.user.findUnique({ where: { id: targetUserId }, select: { id: true, totpEnabledAt: true } });
  if (!target) throw new NotFoundError("Kontot finns inte.");
  if (!target.totpEnabledAt) throw new ValidationError("Personen har ingen tvåfaktor på.");
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: targetUserId }, data: { totpSecretEnc: null, totpPendingEnc: null, totpEnabledAt: null, totpLastStep: null, totpRecoveryHashes: [] } });
    await revokeAllUserSessions(tx, targetUserId);
    await writeAudit(tx, { actorId: actor.id, action: "TWO_FACTOR_RESET", entityType: "User", entityId: targetUserId });
  });
}
