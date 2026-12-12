import { beforeEach, describe, expect, it } from "vitest";
import { MAX_FAILED_LOGINS } from "@/server/auth/constants";
import { authenticate, completeSecondFactor } from "@/server/auth/login";
import { createSession, validateSession } from "@/server/auth/session-store";
import { decryptSecret, signChallenge, stepOf, totpCode } from "@/server/auth/totp";
import { ForbiddenError, ValidationError } from "@/server/errors";
import {
  adminResetTwoFactor,
  confirmTwoFactorSetup,
  disableTwoFactor,
  getPendingSetup,
  getTwoFactorStatus,
  regenerateRecoveryCodes,
  startTwoFactorSetup,
} from "@/server/services/two-factor";
import { TEST_PASSWORD, makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const T0 = new Date("2026-11-26T10:00:00Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

beforeEach(async () => {
  await resetDb(db);
});

/** En administratör med påslagen tvåfaktor. Returnerar hemligheten och återställningskoderna. */
async function adminWith2fa() {
  const admin = await makeAdmin(db, "Adam Admin");
  const setup = await startTwoFactorSetup(db, admin.id, TEST_PASSWORD);
  const { recoveryCodes } = await confirmTwoFactorSetup(db, admin.id, totpCode(setup.secret, stepOf(T0)), T0);
  return { admin, secret: setup.secret, recoveryCodes };
}
const login = (email: string, now: Date) => authenticate(db, { email, password: TEST_PASSWORD, audience: "ADMIN", ipAddress: "10.0.0.1" }, now);

describe("slå på tvåfaktor", () => {
  it("hemligheten sparas krypterad, aktiveras först med en riktig kod, och ger 10 återställningskoder som bara finns som hashar", async () => {
    const admin = await makeAdmin(db);
    const setup = await startTwoFactorSetup(db, admin.id, TEST_PASSWORD);
    expect(setup.uri).toContain(`secret=${setup.secret}`);
    expect(await getTwoFactorStatus(db, admin.id)).toMatchObject({ enabled: false, setupPending: true });
    const stored = await db.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(stored.totpPendingEnc).not.toContain(setup.secret); // aldrig i klartext
    expect(decryptSecret(stored.totpPendingEnc!)).toBe(setup.secret);
    expect((await getPendingSetup(db, admin.id))?.secret).toBe(setup.secret); // sidan kan laddas om under uppsättningen

    await expect(confirmTwoFactorSetup(db, admin.id, "000000", T0)).rejects.toBeInstanceOf(ValidationError); // fel kod
    expect((await getTwoFactorStatus(db, admin.id)).enabled).toBe(false);

    const { recoveryCodes } = await confirmTwoFactorSetup(db, admin.id, totpCode(setup.secret, stepOf(T0)), T0);
    expect(recoveryCodes).toHaveLength(10);
    const after = await db.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect([after.totpPendingEnc, after.totpEnabledAt]).toEqual([null, T0]);
    expect(after.totpRecoveryHashes).toHaveLength(10);
    expect(after.totpRecoveryHashes.some((h) => recoveryCodes.some((c) => h.includes(c)))).toBe(false);
    expect(await db.auditLog.count({ where: { action: "TWO_FACTOR_ENABLED", actorId: admin.id } })).toBe(1);
    expect(JSON.stringify(await db.auditLog.findMany())).not.toContain(setup.secret); // aldrig hemligheten i loggen
    await expect(startTwoFactorSetup(db, admin.id, TEST_PASSWORD)).rejects.toBeInstanceOf(ValidationError); // redan på
  });

  it("kräver lösenordet för att börja: fel eller saknat lösenord ger ingen hemlighet och räknas som felaktigt försök", async () => {
    const admin = await makeAdmin(db);
    await expect(startTwoFactorSetup(db, admin.id, "fel-lösenord", T0)).rejects.toBeInstanceOf(ValidationError);
    await expect(startTwoFactorSetup(db, admin.id, "", T0)).rejects.toBeInstanceOf(ValidationError);
    const after = await db.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect([after.totpPendingEnc, after.totpEnabledAt]).toEqual([null, null]);
    expect(after.failedLoginCount).toBe(2);
    expect((await startTwoFactorSetup(db, admin.id, TEST_PASSWORD, T0)).secret).toBeTruthy();
  });

  it("bara administratörer kan slå på tvåfaktor", async () => {
    const emp = await makeEmployee(db, { firstName: "Eva", lastName: "Shop" });
    await expect(startTwoFactorSetup(db, emp.user!.id, TEST_PASSWORD)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("inloggning i två steg", () => {
  it("lösenordet räcker inte: ingen session och inget LOGIN_SUCCESS förrän koden stämmer", async () => {
    const { admin, secret } = await adminWith2fa();
    const r1 = await login(admin.email, at(60));
    expect(r1).toMatchObject({ ok: false, reason: "SECOND_FACTOR" });
    expect(await db.auditLog.count({ where: { action: "LOGIN_SUCCESS" } })).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: admin.id } })).lastLoginAt).toBeNull();
    const challenge = (r1 as { challenge: string }).challenge;

    const ok = await completeSecondFactor(db, { challenge, code: totpCode(secret, stepOf(at(90))), ipAddress: "10.0.0.1" }, at(90));
    expect(ok).toMatchObject({ ok: true, context: "ADMIN", user: { id: admin.id, role: "ADMIN" } });
    expect(await db.auditLog.count({ where: { action: "LOGIN_SUCCESS", actorId: admin.id } })).toBe(1);
  });

  it("fel kod nekas och räknas som felaktig inloggning; efter fem fel spärras kontot, även med rätt kod", async () => {
    const { admin, secret } = await adminWith2fa();
    const { challenge } = (await login(admin.email, at(60))) as { challenge: string };
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i++) {
      expect(await completeSecondFactor(db, { challenge, code: "000000" }, at(70 + i))).toMatchObject({ ok: false, reason: "INVALID" });
    }
    expect(await completeSecondFactor(db, { challenge, code: "000000" }, at(80))).toMatchObject({ ok: false, reason: "LOCKED" });
    expect(await completeSecondFactor(db, { challenge, code: totpCode(secret, stepOf(at(85))) }, at(85))).toMatchObject({ ok: false, reason: "LOCKED" });
    expect(await login(admin.email, at(90))).toMatchObject({ ok: false, reason: "LOCKED" });
  });

  it("samma kod fungerar inte två gånger (även samtidigt), men nästa kod gör det", async () => {
    const { admin, secret } = await adminWith2fa();
    const code = totpCode(secret, stepOf(at(95)));
    const [{ challenge: c1 }, { challenge: c2 }] = [(await login(admin.email, at(95))) as { challenge: string }, (await login(admin.email, at(95))) as { challenge: string }];
    const both = await Promise.all([completeSecondFactor(db, { challenge: c1, code }, at(95)), completeSecondFactor(db, { challenge: c2, code }, at(95))]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    // koden för samma steg som aktiveringen (stepOf(T0)) kan inte återanvändas direkt efter aktivering
    const { challenge: c3 } = (await login(admin.email, at(100))) as { challenge: string };
    expect(await completeSecondFactor(db, { challenge: c3, code: totpCode(secret, stepOf(T0)) }, at(100))).toMatchObject({ ok: false });
    expect(await completeSecondFactor(db, { challenge: c3, code: totpCode(secret, stepOf(at(130))) }, at(130))).toMatchObject({ ok: true });
  });

  it("utmaningen går ut efter 5 minuter, kan inte förfalskas och gäller bara kontot den utfärdades för", async () => {
    const { admin, secret } = await adminWith2fa();
    const other = await makeAdmin(db, "Berit");
    const { challenge } = (await login(admin.email, at(60))) as { challenge: string };
    expect(await completeSecondFactor(db, { challenge, code: totpCode(secret, stepOf(at(500))) }, at(500))).toMatchObject({ ok: false, reason: "EXPIRED" });
    expect(await completeSecondFactor(db, { challenge: "skräp", code: "123456" }, at(60))).toMatchObject({ ok: false, reason: "EXPIRED" });
    // en giltig utmaning för ett konto utan tvåfaktor ger inget
    const forOther = signChallenge({ userId: other.id, audience: "ADMIN" }, at(60));
    expect(await completeSecondFactor(db, { challenge: forOther, code: "123456" }, at(61))).toMatchObject({ ok: false, reason: "INVALID" });
  });

  it("återställningskod fungerar en gång, loggas, och används inte upp av misstag", async () => {
    const { admin, recoveryCodes } = await adminWith2fa();
    const { challenge } = (await login(admin.email, at(60))) as { challenge: string };
    const lower = recoveryCodes[0].toLowerCase().replace("-", " "); // tolerant inmatning
    expect(await completeSecondFactor(db, { challenge, code: lower }, at(61))).toMatchObject({ ok: true });
    expect((await getTwoFactorStatus(db, admin.id)).recoveryCodesLeft).toBe(9);
    expect(await db.auditLog.count({ where: { action: "TWO_FACTOR_RECOVERY_USED" } })).toBe(1);
    const { challenge: c2 } = (await login(admin.email, at(70))) as { challenge: string };
    expect(await completeSecondFactor(db, { challenge: c2, code: recoveryCodes[0] }, at(71))).toMatchObject({ ok: false }); // redan använd
    expect(await completeSecondFactor(db, { challenge: c2, code: recoveryCodes[1] }, at(72))).toMatchObject({ ok: true });
  });

  it("anställningsinloggningen och konton utan tvåfaktor påverkas inte", async () => {
    const { admin } = await adminWith2fa();
    // samma konto via anställningsinloggningen kräver inte tvåfaktor (det ger inte adminåtkomst)
    await db.employee.create({ data: { userId: admin.id, firstName: "Adam", lastName: "Admin", category: "GOLFSHOP", isTestData: true } });
    expect(await authenticate(db, { email: admin.email, password: TEST_PASSWORD, audience: "EMPLOYEE" }, at(60))).toMatchObject({ ok: true, context: "EMPLOYEE" });
    const plain = await makeAdmin(db, "Utan");
    expect(await login(plain.email, at(60))).toMatchObject({ ok: true, context: "ADMIN" });
    expect(await authenticate(db, { email: admin.email, password: "fel-lösenord-12345", audience: "ADMIN" }, at(60))).toMatchObject({ ok: false, reason: "INVALID" });
  });
});

describe("stänga av, nya koder och nollställning", () => {
  it("stänga av kräver både lösenord och kod; efteråt är kontot som förut", async () => {
    const { admin, secret } = await adminWith2fa();
    const code = () => totpCode(secret, stepOf(at(200)));
    await expect(disableTwoFactor(db, admin.id, { password: "fel-lösenord-12345", code: code() }, at(200))).rejects.toThrow(/Lösenordet/);
    await expect(disableTwoFactor(db, admin.id, { password: TEST_PASSWORD, code: "000000" }, at(200))).rejects.toThrow(/Koden/);
    expect((await getTwoFactorStatus(db, admin.id)).enabled).toBe(true);
    await disableTwoFactor(db, admin.id, { password: TEST_PASSWORD, code: code() }, at(200));
    const after = await db.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect([after.totpSecretEnc, after.totpEnabledAt, after.totpRecoveryHashes]).toEqual([null, null, []]);
    expect(await login(admin.email, at(300))).toMatchObject({ ok: true });
    expect(await db.auditLog.count({ where: { action: "TWO_FACTOR_DISABLED" } })).toBe(1);
  });

  it("nya återställningskoder gör de gamla ogiltiga", async () => {
    const { admin, secret, recoveryCodes } = await adminWith2fa();
    const { recoveryCodes: fresh } = await regenerateRecoveryCodes(db, admin.id, { password: TEST_PASSWORD, code: totpCode(secret, stepOf(at(200))) }, at(200));
    expect(fresh).toHaveLength(10);
    expect(fresh.some((c) => recoveryCodes.includes(c))).toBe(false);
    const { challenge } = (await login(admin.email, at(300))) as { challenge: string };
    expect(await completeSecondFactor(db, { challenge, code: recoveryCodes[0] }, at(301))).toMatchObject({ ok: false });
    expect(await completeSecondFactor(db, { challenge, code: fresh[0] }, at(302))).toMatchObject({ ok: true });
  });

  it("en annan administratör kan nollställa (och avslutar personens inloggningar); den egna går inte, och den som inte är admin nekas", async () => {
    const { admin } = await adminWith2fa();
    const boss = await makeAdmin(db, "Berit Chef");
    const emp = await makeEmployee(db, { firstName: "Eva", lastName: "Shop" });
    const { token } = await createSession(db, admin.id, "ADMIN", {});
    expect(await validateSession(db, token, at(10))).not.toBeNull();

    await expect(adminResetTwoFactor(db, { id: admin.id, role: "ADMIN" }, admin.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(adminResetTwoFactor(db, { id: emp.user!.id, role: "GOLFSHOP" }, admin.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(adminResetTwoFactor(db, { id: boss.id, role: "ADMIN" }, boss.id)).rejects.toBeInstanceOf(ValidationError);
    await adminResetTwoFactor(db, { id: boss.id, role: "ADMIN" }, admin.id);

    expect((await getTwoFactorStatus(db, admin.id)).enabled).toBe(false);
    expect(await validateSession(db, token, at(20))).toBeNull(); // inloggningar avslutade
    expect(await db.auditLog.count({ where: { action: "TWO_FACTOR_RESET", actorId: boss.id, entityId: admin.id } })).toBe(1);
    expect(await login(admin.email, at(60))).toMatchObject({ ok: true }); // kan logga in igen och sätta upp på nytt
    await expect(adminResetTwoFactor(db, { id: boss.id, role: "ADMIN" }, admin.id)).rejects.toThrow(/ingen tvåfaktor/);
  });
});

describe("saknad APP_SECRET i drift", () => {
  it("vägrar slå på tvåfaktor och vägrar inloggning (hellre än att hoppa över tvåfaktorn)", async () => {
    const { admin } = await adminWith2fa();
    const prev = { env: process.env.NODE_ENV, secret: process.env.APP_SECRET };
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.APP_SECRET;
    try {
      expect(await login(admin.email, at(60))).toMatchObject({ ok: false, reason: "TWO_FACTOR_UNAVAILABLE" });
      const other = await makeAdmin(db, "Ny");
      await expect(startTwoFactorSetup(db, other.id, TEST_PASSWORD)).rejects.toThrow(/APP_SECRET/);
      // ett konto utan tvåfaktor kan fortfarande logga in
      expect(await login(other.email, at(60))).toMatchObject({ ok: true });
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prev.env;
      if (prev.secret) process.env.APP_SECRET = prev.secret;
    }
  });
});
