import { beforeEach, describe, expect, it } from "vitest";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { resetPersonalCode } from "@/server/services/accounts";
import { createLoginSlip, peekLoginSlip, redeemLoginSlip } from "@/server/services/login-slips";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-12-02T10:00:00Z");
const DAY = 24 * 3_600_000;

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const admin = await makeAdmin(db, "Adam");
  const boll = await makeEmployee(db, { firstName: "Bo", lastName: "Boll", category: "BOLLPLOCKARE" });
  const golf = await makeEmployee(db, { firstName: "Gun", lastName: "Golf", category: "GOLFSHOP" });
  return { admin: { id: admin.id, role: "ADMIN" as const }, boll, golf, bollActor: { id: boll.user!.id, role: "BOLLPLOCKARE" as const } };
}

describe("personlig inloggningslapp", () => {
  it("Admin skapar en lapp; den visar namnet, kan användas en gång och sparas bara som hash", async () => {
    const w = await world();
    const slip = await createLoginSlip(db, w.admin, w.boll.employee.id, NOW);
    expect(slip.firstName).toBe("Bo");
    const row = await db.loginSlip.findFirstOrThrow();
    expect(row.tokenHash).not.toContain(slip.token);
    expect(JSON.stringify(await db.auditLog.findMany())).not.toContain(slip.token);

    expect(await peekLoginSlip(db, slip.token, NOW)).toEqual({ firstName: "Bo" });
    const who = await redeemLoginSlip(db, slip.token, {}, NOW);
    expect(who).toMatchObject({ userId: w.boll.user!.id, role: "BOLLPLOCKARE", categories: ["BOLLPLOCKARE"] });
    // Andra gången går det inte.
    await expect(redeemLoginSlip(db, slip.token, {}, NOW)).rejects.toBeInstanceOf(ValidationError);
    expect(await peekLoginSlip(db, slip.token, NOW)).toBeNull();
    const actions = (await db.auditLog.findMany()).map((a) => a.action);
    expect(actions).toContain("LOGIN_SLIP_CREATED");
    expect(actions).toContain("LOGIN_SLIP_USED");
  });

  it("två som försöker samtidigt: bara en får använda lappen", async () => {
    const w = await world();
    const slip = await createLoginSlip(db, w.admin, w.boll.employee.id, NOW);
    const results = await Promise.allSettled([redeemLoginSlip(db, slip.token, {}, NOW), redeemLoginSlip(db, slip.token, {}, NOW)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("gäller bara en kort tid", async () => {
    const w = await world();
    const slip = await createLoginSlip(db, w.admin, w.boll.employee.id, NOW);
    const late = new Date(NOW.getTime() + 4 * DAY);
    expect(await peekLoginSlip(db, slip.token, late)).toBeNull();
    await expect(redeemLoginSlip(db, slip.token, {}, late)).rejects.toBeInstanceOf(ValidationError);
  });

  it("en ny lapp gör den förra ogiltig", async () => {
    const w = await world();
    const a = await createLoginSlip(db, w.admin, w.boll.employee.id, NOW);
    const b = await createLoginSlip(db, w.admin, w.boll.employee.id, NOW);
    await expect(redeemLoginSlip(db, a.token, {}, NOW)).rejects.toBeInstanceOf(ValidationError);
    await expect(redeemLoginSlip(db, b.token, {}, NOW)).resolves.toBeTruthy();
  });

  it("en ny personlig kod gör oanvända lappar ogiltiga", async () => {
    const w = await world();
    const slip = await createLoginSlip(db, w.admin, w.boll.employee.id, NOW);
    await resetPersonalCode(db, w.admin, w.boll.employee.id);
    await expect(redeemLoginSlip(db, slip.token, {}, NOW)).rejects.toBeInstanceOf(ValidationError);
  });

  it("bara Admin får skapa lappar", async () => {
    const w = await world();
    await expect(createLoginSlip(db, w.bollActor, w.boll.employee.id, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createLoginSlip(db, { id: w.golf.user!.id, role: "GOLFSHOP" }, w.boll.employee.id, NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("aldrig för administratörer, personer utan konto eller inaktiva", async () => {
    const w = await world();
    const adminEmp = await makeEmployee(db, { firstName: "Ad", lastName: "Min", category: "GOLFSHOP" });
    await db.user.update({ where: { id: adminEmp.user!.id }, data: { role: "ADMIN" } });
    await expect(createLoginSlip(db, w.admin, adminEmp.employee.id, NOW)).rejects.toBeInstanceOf(ValidationError);
    const noAccount = await makeEmployee(db, { firstName: "Ny", lastName: "Person", category: "BOLLPLOCKARE", withUser: false });
    await expect(createLoginSlip(db, w.admin, noAccount.employee.id, NOW)).rejects.toBeInstanceOf(ValidationError);
    await db.employee.update({ where: { id: w.boll.employee.id }, data: { status: "INACTIVE" } });
    await expect(createLoginSlip(db, w.admin, w.boll.employee.id, NOW)).rejects.toBeInstanceOf(ValidationError);
  });

  it("slutar fungera om personen blir inaktiv eller kontot spärras innan lappen används", async () => {
    const w = await world();
    const slip = await createLoginSlip(db, w.admin, w.boll.employee.id, NOW);
    await db.user.update({ where: { id: w.boll.user!.id }, data: { lockedUntil: new Date(NOW.getTime() + 3_600_000) } });
    expect(await peekLoginSlip(db, slip.token, NOW)).toBeNull();
    await expect(redeemLoginSlip(db, slip.token, {}, NOW)).rejects.toBeInstanceOf(ValidationError);
    // Misslyckat försök förbrukar inte lappen (allt rullas tillbaka), så den fungerar när spärren gått ut.
    const later = new Date(NOW.getTime() + 2 * 3_600_000);
    await expect(redeemLoginSlip(db, slip.token, {}, later)).resolves.toBeTruthy();

    const slip2 = await createLoginSlip(db, w.admin, w.boll.employee.id, later);
    await db.employee.update({ where: { id: w.boll.employee.id }, data: { status: "INACTIVE" } });
    await expect(redeemLoginSlip(db, slip2.token, {}, later)).rejects.toBeInstanceOf(ValidationError);
  });

  it("gissade eller konstiga koder ger bara 'fungerar inte'", async () => {
    await world();
    for (const bad of ["", "x", "a".repeat(200), "A".repeat(32)]) {
      expect(await peekLoginSlip(db, bad, NOW)).toBeNull();
      await expect(redeemLoginSlip(db, bad, {}, NOW)).rejects.toBeInstanceOf(ValidationError);
    }
  });
});
