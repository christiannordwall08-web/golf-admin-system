import { beforeEach, describe, expect, it } from "vitest";
import { authenticate } from "@/server/auth/login";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { createEmployeeAccount, createPersonAccount } from "@/server/services/accounts";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-24T11:00:00Z");

beforeEach(async () => {
  await resetDb(db);
});

/** Två administratörer (som i verksamheten: flera admins som styr över de anställda) och två vanliga anställda. */
async function world() {
  const adam = await makeAdmin(db, "Adam");
  const berit = await makeAdmin(db, "Berit");
  const golf = await makeEmployee(db, { firstName: "Gun", lastName: "Golf", category: "GOLFSHOP" });
  const boll = await makeEmployee(db, { firstName: "Bo", lastName: "Boll", category: "BOLLPLOCKARE" });
  return {
    adam: { id: adam.id, role: "ADMIN" as const },
    berit: { id: berit.id, role: "ADMIN" as const },
    golf: { id: golf.user!.id, role: "GOLFSHOP" as const },
    boll: { id: boll.user!.id, role: "BOLLPLOCKARE" as const },
  };
}

const base = { lastName: "Nyman", workplaces: ["GOLFSHOP"] as const };

describe("createPersonAccount – alla administratörer kan skapa nya anställda", () => {
  it("varje administratör kan skapa en anställd, och koden fungerar som lösenord i den vanliga inloggningen", async () => {
    const w = await world();
    for (const [i, admin] of [w.adam, w.berit].entries()) {
      const email = `ny${i}@example.test`;
      const r = await createPersonAccount(db, admin, { ...base, firstName: `Person${i}`, email }, NOW);
      const user = await db.user.findUniqueOrThrow({ where: { id: r.userId }, include: { employees: true } });
      expect(user.role).toBe("GOLFSHOP");
      expect(user.employees).toHaveLength(1);
      expect(user.passwordHash).not.toContain(r.code);
      expect(await authenticate(db, { email, password: r.code, audience: "EMPLOYEE" }, NOW)).toMatchObject({ ok: true });
      // en vanlig anställd kommer aldrig in i adminpanelen med koden
      expect(await authenticate(db, { email, password: r.code, audience: "ADMIN" }, NOW)).toMatchObject({ ok: false, reason: "WRONG_AUDIENCE" });
    }
  });

  it("vanliga anställda (Golfshop, Bollplockare) får inte skapa konton", async () => {
    const w = await world();
    for (const actor of [w.golf, w.boll]) {
      await expect(createPersonAccount(db, actor, { ...base, firstName: "X", email: "x@example.test" }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(await db.user.count({ where: { email: "x@example.test" } })).toBe(0);
  });

  it("Golfshop, Bollplockare eller båda: en anställning per vald arbetsplats", async () => {
    const w = await world();
    const gol = await createPersonAccount(db, w.adam, { ...base, firstName: "Gol", email: "gol@example.test", workplaces: ["GOLFSHOP"] }, NOW);
    const bol = await createPersonAccount(db, w.adam, { ...base, firstName: "Bol", email: "bol@example.test", workplaces: ["BOLLPLOCKARE"] }, NOW);
    const bada = await createPersonAccount(db, w.adam, { ...base, firstName: "Bada", email: "bada@example.test", workplaces: ["BOLLPLOCKARE", "GOLFSHOP"] }, NOW);
    expect(gol.employeeIds).toHaveLength(1);
    expect((await db.user.findUniqueOrThrow({ where: { id: bol.userId } })).role).toBe("BOLLPLOCKARE");
    expect(bada.employeeIds).toHaveLength(2);
    const both = await db.employee.findMany({ where: { userId: bada.userId } });
    expect(both.map((e) => e.category).sort()).toEqual(["BOLLPLOCKARE", "GOLFSHOP"]);
    expect((await db.user.findUniqueOrThrow({ where: { id: bada.userId } })).role).toBe("GOLFSHOP");
    expect(both.every((e) => e.firstName === "Bada" && e.email === "bada@example.test")).toBe(true);
  });

  it("timlön: startlönen sätts för varje anställning och får vanlig lönehistorik", async () => {
    const w = await world();
    const r = await createPersonAccount(db, w.adam, { ...base, firstName: "Lena", email: "lena@example.test", workplaces: ["GOLFSHOP", "BOLLPLOCKARE"], hourlyRateKr: "150,50" }, NOW);
    for (const id of r.employeeIds) {
      const e = await db.employee.findUniqueOrThrow({ where: { id }, include: { payRates: true } });
      expect([e.hourlyPaid, e.fixedSalary]).toEqual([true, false]);
      expect(e.payRates.map((p) => p.hourlyRateOre)).toEqual([15_050]);
      expect(e.payRates[0].createdById).toBe(w.adam.id);
    }
    // utan startlön: ingen lönepost ("Lön saknas" visas tills Admin anger den)
    const utan = await createPersonAccount(db, w.adam, { ...base, firstName: "Utan", email: "utan@example.test" }, NOW);
    expect(await db.payRate.count({ where: { employeeId: utan.employeeIds[0] } })).toBe(0);
  });

  it("fast lön och 'ingår inte i timlön' sätts rätt, och timlön kan inte kombineras med dem", async () => {
    const w = await world();
    const fast = await createPersonAccount(db, w.adam, { ...base, firstName: "Fast", email: "fast@example.test", pay: "FIXED" }, NOW);
    const ej = await createPersonAccount(db, w.adam, { ...base, firstName: "Ej", email: "ej@example.test", pay: "NONE" }, NOW);
    const get = (id: string) => db.employee.findUniqueOrThrow({ where: { id } });
    expect(await get(fast.employeeIds[0])).toMatchObject({ hourlyPaid: false, fixedSalary: true });
    expect(await get(ej.employeeIds[0])).toMatchObject({ hourlyPaid: false, fixedSalary: false });
    await expect(createPersonAccount(db, w.adam, { ...base, firstName: "F", email: "f@example.test", pay: "FIXED", hourlyRateKr: "150" }, NOW)).rejects.toThrow(/timlön/i);
  });

  it("administratör: får adminrollen, kan logga in i adminpanelen och kan i sin tur skapa konton", async () => {
    const w = await world();
    const lars = await createPersonAccount(db, w.adam, { firstName: "Admin", lastName: "Ett", email: "admin.ett@example.test", workplaces: ["GOLFSHOP"], isAdmin: true, receivesDailyClosings: true }, NOW);
    const user = await db.user.findUniqueOrThrow({ where: { id: lars.userId } });
    expect(user).toMatchObject({ role: "ADMIN", receivesDailyClosings: true });
    expect(await db.employee.findUniqueOrThrow({ where: { id: lars.employeeIds[0] } })).toMatchObject({ hourlyPaid: false, fixedSalary: false }); // standard för admin: ingår inte i timlön
    const login = await authenticate(db, { email: "admin.ett@example.test", password: lars.code, audience: "ADMIN" }, NOW);
    expect(login).toMatchObject({ ok: true, context: "ADMIN" });
    // den nya administratören kan själv skapa en anställd
    const next = await createPersonAccount(db, { id: lars.userId, role: "ADMIN" }, { ...base, firstName: "Kalle", email: "kalle@example.test" }, NOW);
    expect(next.employeeIds).toHaveLength(1);
    // administratör utan egen anställning: visningsnamn på kontot, ingen personalpost
    const bara = await createPersonAccount(db, w.adam, { firstName: "Bara", lastName: "Admin", email: "bara@example.test", workplaces: [], isAdmin: true }, NOW);
    expect(bara.employeeIds).toEqual([]);
    expect(await db.user.findUniqueOrThrow({ where: { id: bara.userId } })).toMatchObject({ role: "ADMIN", name: "Bara Admin" });
  });

  it("avvisar ogiltiga uppgifter och dubbletter, och skapar då ingenting", async () => {
    const w = await world();
    const ok = { ...base, firstName: "Ok", email: "ok@example.test" };
    await createPersonAccount(db, w.adam, ok, NOW);
    const before = await db.user.count();
    const bad: [string, Parameters<typeof createPersonAccount>[2]][] = [
      ["redan", { ...ok, email: " OK@Example.test " }], // samma e-post, annan stavning
      ["förnamn", { ...ok, firstName: "  ", email: "a@example.test" }],
      ["e-post", { ...ok, email: "inte-en-epost" }],
      ["arbetsplats", { ...ok, email: "b@example.test", workplaces: [] }], // ingen arbetsplats och inte admin
      ["arbetsplats", { ...ok, email: "c@example.test", workplaces: ["GOLFSHOP", "GOLFSHOP"] }],
      ["dagsavslut", { ...ok, email: "d@example.test", receivesDailyClosings: true }], // bara admins
      ["kronor", { ...ok, email: "e@example.test", hourlyRateKr: "hundra" }],
      ["mellan", { ...ok, email: "f@example.test", hourlyRateKr: "15000" }], // troligen felskrivet
      ["mellan", { ...ok, email: "g@example.test", hourlyRateKr: "0" }],
    ];
    for (const [fragment, input] of bad) {
      await expect(createPersonAccount(db, w.adam, input, NOW)).rejects.toThrow(new RegExp(fragment, "i"));
    }
    await expect(createPersonAccount(db, w.adam, { ...ok, email: "h@example.test", workplaces: ["INTE_EN_PLATS" as never] }, NOW)).rejects.toBeInstanceOf(ValidationError);
    expect(await db.user.count()).toBe(before);
  });

  it("revisionslogg: vem som skapade vad, men aldrig koden", async () => {
    const w = await world();
    const a = await createPersonAccount(db, w.berit, { firstName: "Ad", lastName: "Min", email: "ad@example.test", workplaces: ["GOLFSHOP"], isAdmin: true }, NOW);
    const rows = await db.auditLog.findMany({ where: { action: { in: ["EMPLOYEE_ACCOUNT_CREATED", "ADMIN_ACCOUNT_CREATED"] } } });
    expect(rows.map((r) => r.action).sort()).toEqual(["ADMIN_ACCOUNT_CREATED", "EMPLOYEE_ACCOUNT_CREATED"]);
    expect(rows.every((r) => r.actorId === w.berit.id)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(a.code);
  });

  it("createEmployeeAccount (äldre ingång) skapar fortfarande en anställd med timlön på en arbetsplats", async () => {
    const w = await world();
    const r = await createEmployeeAccount(db, w.berit, { firstName: "Nils", lastName: "Nyman", email: "nils@example.test", category: "BOLLPLOCKARE" });
    expect(await db.employee.findUniqueOrThrow({ where: { id: r.employeeId } })).toMatchObject({ category: "BOLLPLOCKARE", hourlyPaid: true, userId: r.userId });
  });
});
