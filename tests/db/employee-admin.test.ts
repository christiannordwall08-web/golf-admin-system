import { beforeEach, describe, expect, it } from "vitest";
import { MAX_FAILED_LOGINS } from "@/server/auth/constants";
import { authenticate } from "@/server/auth/login";
import { createSession } from "@/server/auth/session-store";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { createPersonAccount } from "@/server/services/accounts";
import { addWorkplace, applyDueEmploymentEnds, setAdminAccess, setEmploymentStatus, setPayType, updateEmployeeDetails } from "@/server/services/employee-admin";
import { changeOwnPassword } from "@/server/services/own-account";
import { makeAdmin, makeEmployee, makeShift, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-24T11:00:00Z");

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adam = await makeAdmin(db, "Adam");
  const berit = await makeAdmin(db, "Berit");
  const golf = await makeEmployee(db, { firstName: "Gun", lastName: "Golf", category: "GOLFSHOP" });
  return {
    adam: { id: adam.id, role: "ADMIN" as const },
    berit: { id: berit.id, role: "ADMIN" as const },
    golf: { id: golf.user!.id, role: "GOLFSHOP" as const },
    golfEmployeeId: golf.employee.id,
  };
}

/** En person med konto skapad på riktigt sätt, så att inloggningskoden är känd. */
async function person(actor: { id: string; role: "ADMIN" }, over: Partial<Parameters<typeof createPersonAccount>[2]> = {}) {
  const email = over.email ?? "pelle@example.test";
  const r = await createPersonAccount(db, actor, { firstName: "Pelle", lastName: "Person", email, workplaces: ["GOLFSHOP"], ...over }, NOW);
  return { ...r, email, employeeId: r.employeeIds[0] };
}

describe("updateEmployeeDetails", () => {
  it("ändrar namn, e-post och telefon för alla personens anställningar, och e-post ändrar även inloggningen", async () => {
    const w = await world();
    const p = await person(w.adam, { workplaces: ["GOLFSHOP", "BOLLPLOCKARE"] });
    await createSession(db, p.userId, "EMPLOYEE");
    await updateEmployeeDetails(db, w.berit, p.employeeId, { firstName: " Per ", lastName: "Persson", email: "Per.Persson@Example.test", phone: "070-123 45 67" });
    const rows = await db.employee.findMany({ where: { userId: p.userId } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.firstName === "Per" && r.lastName === "Persson" && r.email === "per.persson@example.test" && r.phone === "070-123 45 67")).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: p.userId } })).email).toBe("per.persson@example.test");
    expect(await db.session.count({ where: { userId: p.userId } })).toBe(0); // loggas ut när inloggningen ändras
    expect(await authenticate(db, { email: "per.persson@example.test", password: p.code, audience: "EMPLOYEE" }, NOW)).toMatchObject({ ok: true });
    expect(await authenticate(db, { email: p.email, password: p.code, audience: "EMPLOYEE" }, NOW)).toMatchObject({ ok: false });
  });

  it("avvisar ogiltigt, dubbletter och tom e-post för någon med konto, och bara admin får ändra", async () => {
    const w = await world();
    const a = await person(w.adam);
    const b = await person(w.adam, { email: "b@example.test" });
    const ok = { firstName: "A", lastName: "B", email: "a@example.test", phone: "" };
    await expect(updateEmployeeDetails(db, w.adam, a.employeeId, { ...ok, firstName: " " })).rejects.toThrow(/förnamn/);
    await expect(updateEmployeeDetails(db, w.adam, a.employeeId, { ...ok, email: "inte-epost" })).rejects.toThrow(/e-post/i);
    await expect(updateEmployeeDetails(db, w.adam, a.employeeId, { ...ok, email: "" })).rejects.toThrow(/behöver en e-post/);
    await expect(updateEmployeeDetails(db, w.adam, a.employeeId, { ...ok, phone: "ring mig" })).rejects.toThrow(/Telefon/);
    await expect(updateEmployeeDetails(db, w.adam, a.employeeId, { ...ok, email: "b@example.test" })).rejects.toThrow(/redan/);
    await expect(updateEmployeeDetails(db, w.golf, b.employeeId, ok)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateEmployeeDetails(db, w.adam, "finns-inte", ok)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("revisionsloggen visar vilka fält som ändrades, aldrig värdena", async () => {
    const w = await world();
    const p = await person(w.adam);
    await updateEmployeeDetails(db, w.adam, p.employeeId, { firstName: "Pelle", lastName: "Person", email: p.email, phone: "070-999 99 99" });
    const row = await db.auditLog.findFirstOrThrow({ where: { action: "EMPLOYEE_UPDATED" } });
    expect(row.metadata).toEqual({ changed: ["phone"], loginEmailChanged: false });
    expect(JSON.stringify(row)).not.toContain("070-999");
  });
});

describe("setPayType", () => {
  it("byter mellan timlön, fast lön och ingår inte, och loggar före och efter", async () => {
    const w = await world();
    const p = await person(w.adam);
    const pay = async () => {
      const e = await db.employee.findUniqueOrThrow({ where: { id: p.employeeId } });
      return [e.hourlyPaid, e.fixedSalary];
    };
    expect(await pay()).toEqual([true, false]);
    await setPayType(db, w.berit, p.employeeId, "FIXED");
    expect(await pay()).toEqual([false, true]);
    await setPayType(db, w.berit, p.employeeId, "NONE");
    expect(await pay()).toEqual([false, false]);
    await setPayType(db, w.berit, p.employeeId, "HOURLY");
    expect(await pay()).toEqual([true, false]);
    const log = await db.auditLog.findMany({ where: { action: "PAY_TYPE_CHANGED" }, orderBy: { createdAt: "asc" } });
    expect(log.map((l) => [(l.before as { pay: string }).pay, (l.after as { pay: string }).pay])).toEqual([["HOURLY", "FIXED"], ["FIXED", "NONE"], ["NONE", "HOURLY"]]);
    await expect(setPayType(db, w.golf, p.employeeId, "NONE")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setPayType(db, w.adam, p.employeeId, "GRATIS" as never)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("setEmploymentStatus", () => {
  it("avslutad anställning spärrar kontot och loggar ut, men raderar inget, och går att återaktivera", async () => {
    const w = await world();
    const p = await person(w.adam);
    await createSession(db, p.userId, "EMPLOYEE");
    const shift = await makeShift(db, { employeeId: p.employeeId, createdById: w.adam.id, date: "2026-12-02", from: "11:00", to: "15:00" });
    const r = await setEmploymentStatus(db, w.berit, p.employeeId, { status: "INACTIVE", endDate: "2026-11-24" }, NOW); // idag: spärras direkt
    expect(r).toMatchObject({ blockedNow: true, futureShifts: 0, cancelled: 1 }); // passet efter slutdatum släpps (utkast ställs in)
    const e = await db.employee.findUniqueOrThrow({ where: { id: p.employeeId } });
    expect([e.status, e.employmentEndDate?.toISOString().slice(0, 10)]).toEqual(["INACTIVE", "2026-11-24"]);
    expect((await db.user.findUniqueOrThrow({ where: { id: p.userId } })).isActive).toBe(false);
    expect(await db.session.count({ where: { userId: p.userId } })).toBe(0);
    expect(await authenticate(db, { email: p.email, password: p.code, audience: "EMPLOYEE" }, NOW)).toMatchObject({ ok: false });
    expect(await db.shift.count({ where: { id: shift.id } })).toBe(1); // historik och pass finns kvar

    await setEmploymentStatus(db, w.berit, p.employeeId, { status: "ACTIVE" }, NOW);
    expect(await authenticate(db, { email: p.email, password: p.code, audience: "EMPLOYEE" }, NOW)).toMatchObject({ ok: true });
    expect((await db.employee.findUniqueOrThrow({ where: { id: p.employeeId } })).employmentEndDate).toBeNull();
  });

  it("räknar bara kommande, ej inställda pass", async () => {
    const w = await world();
    const p = await person(w.adam);
    await makeShift(db, { employeeId: p.employeeId, createdById: w.adam.id, date: "2026-11-20", from: "11:00", to: "15:00" }); // förflutet
    await makeShift(db, { employeeId: p.employeeId, createdById: w.adam.id, date: "2026-12-03", from: "11:00", to: "15:00" });
    const cancelled = await makeShift(db, { employeeId: p.employeeId, createdById: w.adam.id, date: "2026-12-04", from: "11:00", to: "15:00" });
    await db.shift.update({ where: { id: cancelled.id }, data: { cancelledAt: NOW, workStatus: "CANCELLED" } });
    expect((await setEmploymentStatus(db, w.adam, p.employeeId, { status: "INACTIVE", endDate: "2026-12-31" }, NOW)).futureShifts).toBe(1);
  });

  it("ett slutdatum framåt spärrar först efter sista dagen, och pass efter slutdatum släpps som lediga", async () => {
    const w = await world();
    const p = await person(w.adam);
    const keep = await makeShift(db, { employeeId: p.employeeId, createdById: w.adam.id, date: "2026-12-01", from: "11:00", to: "15:00", publicationStatus: "PUBLISHED" });
    const after = await makeShift(db, { employeeId: p.employeeId, createdById: w.adam.id, date: "2026-12-10", from: "11:00", to: "15:00", publicationStatus: "PUBLISHED" });
    const draft = await makeShift(db, { employeeId: p.employeeId, createdById: w.adam.id, date: "2026-12-11", from: "11:00", to: "15:00" });
    const r = await setEmploymentStatus(db, w.adam, p.employeeId, { status: "INACTIVE", endDate: "2026-12-05" }, NOW);
    expect(r).toEqual({ blockedNow: false, futureShifts: 1, released: 1, cancelled: 2 });
    const e = await db.employee.findUniqueOrThrow({ where: { id: p.employeeId } });
    expect([e.status, e.employmentEndDate?.toISOString().slice(0, 10)]).toEqual(["ACTIVE", "2026-12-05"]);
    expect((await db.user.findUniqueOrThrow({ where: { id: p.userId } })).isActive).toBe(true); // kan arbeta till slutdatum
    expect((await db.shift.findUniqueOrThrow({ where: { id: keep.id } })).workStatus).not.toBe("CANCELLED");
    expect((await db.shift.findUniqueOrThrow({ where: { id: after.id } })).workStatus).toBe("CANCELLED");
    expect((await db.shift.findUniqueOrThrow({ where: { id: draft.id } })).workStatus).toBe("CANCELLED");
    expect(await db.openShift.count()).toBe(1);

    expect(await applyDueEmploymentEnds(db, new Date("2026-12-05T20:00:00Z"))).toBe(0); // sista dagen: fortfarande aktiv
    expect(await applyDueEmploymentEnds(db, new Date("2026-12-06T08:00:00Z"))).toBe(1); // dagen efter: spärrad
    expect((await db.user.findUniqueOrThrow({ where: { id: p.userId } })).isActive).toBe(false);
    expect((await db.employee.findUniqueOrThrow({ where: { id: p.employeeId } })).status).toBe("INACTIVE");
    expect(await applyDueEmploymentEnds(db, new Date("2026-12-07T08:00:00Z"))).toBe(0); // idempotent
  });

  it("har personen en annan aktiv anställning, eller är administratör, spärras inte kontot", async () => {
    const w = await world();
    const both = await person(w.adam, { workplaces: ["GOLFSHOP", "BOLLPLOCKARE"] });
    await setEmploymentStatus(db, w.adam, both.employeeIds[0], { status: "INACTIVE" }, NOW);
    expect((await db.user.findUniqueOrThrow({ where: { id: both.userId } })).isActive).toBe(true);
    await setEmploymentStatus(db, w.adam, both.employeeIds[1], { status: "INACTIVE" }, NOW);
    expect((await db.user.findUniqueOrThrow({ where: { id: both.userId } })).isActive).toBe(false);

    const adm = await person(w.adam, { email: "adm@example.test", isAdmin: true });
    await setEmploymentStatus(db, w.adam, adm.employeeId, { status: "INACTIVE" }, NOW);
    expect((await db.user.findUniqueOrThrow({ where: { id: adm.userId } })).isActive).toBe(true);
  });

  it("man kan inte avsluta sin egen anställning, ogiltigt datum avvisas, och bara admin får", async () => {
    const w = await world();
    const self = await person(w.adam, { email: "self@example.test", isAdmin: true });
    await expect(setEmploymentStatus(db, { id: self.userId, role: "ADMIN" }, self.employeeId, { status: "INACTIVE" }, NOW)).rejects.toThrow(/egen anställning/);
    const p = await person(w.adam);
    await expect(setEmploymentStatus(db, w.adam, p.employeeId, { status: "INACTIVE", endDate: "30 november" }, NOW)).rejects.toThrow(/ÅÅÅÅ-MM-DD/);
    await expect(setEmploymentStatus(db, w.golf, p.employeeId, { status: "INACTIVE" }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("setAdminAccess", () => {
  it("befordran ger adminrollen direkt (inloggningar avslutas), nedgradering återgår till personalrollen", async () => {
    const w = await world();
    const p = await person(w.adam);
    await createSession(db, p.userId, "EMPLOYEE");
    expect(await authenticate(db, { email: p.email, password: p.code, audience: "ADMIN" }, NOW)).toMatchObject({ ok: false, reason: "WRONG_AUDIENCE" });
    await setAdminAccess(db, w.berit, p.employeeId, true);
    expect((await db.user.findUniqueOrThrow({ where: { id: p.userId } })).role).toBe("ADMIN");
    expect(await db.session.count({ where: { userId: p.userId } })).toBe(0);
    expect(await authenticate(db, { email: p.email, password: p.code, audience: "ADMIN" }, NOW)).toMatchObject({ ok: true, context: "ADMIN" });
    await setAdminAccess(db, w.berit, p.employeeId, false);
    expect((await db.user.findUniqueOrThrow({ where: { id: p.userId } })).role).toBe("GOLFSHOP");
    expect(await authenticate(db, { email: p.email, password: p.code, audience: "ADMIN" }, NOW)).toMatchObject({ ok: false });
  });

  it("skydd: inte sin egen behörighet, alltid minst en administratör, kräver konto, och bara admin får", async () => {
    const w = await world();
    const a = await person(w.adam, { email: "a1@example.test", isAdmin: true });
    await expect(setAdminAccess(db, { id: a.userId, role: "ADMIN" }, a.employeeId, false)).rejects.toThrow(/egen administratörsbehörighet/);
    // Adam och Berit är kvar som administratörer, så a kan nedgraderas. Gör dem inaktiva: då är a den sista.
    await db.user.updateMany({ where: { id: { in: [w.adam.id, w.berit.id] } }, data: { isActive: false } });
    await expect(setAdminAccess(db, { id: w.adam.id, role: "ADMIN" }, a.employeeId, false)).rejects.toThrow(/minst en administratör/);
    const noAccount = await makeEmployee(db, { firstName: "Utan", lastName: "Konto", withUser: false });
    await expect(setAdminAccess(db, w.golf, noAccount.employee.id, true)).rejects.toBeInstanceOf(ForbiddenError);
    await db.user.updateMany({ where: { id: { in: [w.adam.id, w.berit.id] } }, data: { isActive: true } });
    await expect(setAdminAccess(db, w.adam, noAccount.employee.id, true)).rejects.toThrow(/inget konto/);
  });

  it("en administratör utan anställning kan inte göras till vanlig anställd", async () => {
    const w = await world();
    const only = await createPersonAccount(db, w.adam, { firstName: "Bara", lastName: "Admin", email: "bara@example.test", workplaces: [], isAdmin: true }, NOW);
    expect(only.employeeIds).toEqual([]); // ingen anställning att visa i personallistan, så här finns inget att nedgradera via den
  });
});

describe("addWorkplace", () => {
  it("lägger till den andra arbetsplatsen med samma namn, kontakt och lönetyp, och inte två gånger", async () => {
    const w = await world();
    const p = await person(w.adam, { pay: "FIXED" });
    const r = await addWorkplace(db, w.berit, p.employeeId, "BOLLPLOCKARE", NOW);
    const added = await db.employee.findUniqueOrThrow({ where: { id: r.employeeId } });
    expect(added).toMatchObject({ userId: p.userId, category: "BOLLPLOCKARE", firstName: "Pelle", lastName: "Person", email: p.email, hourlyPaid: false, fixedSalary: true, status: "ACTIVE" });
    await expect(addWorkplace(db, w.berit, p.employeeId, "BOLLPLOCKARE", NOW)).rejects.toThrow(/redan/);
    await expect(addWorkplace(db, w.berit, p.employeeId, "GOLFSHOP", NOW)).rejects.toThrow(/redan/);
    await expect(addWorkplace(db, w.golf, p.employeeId, "BOLLPLOCKARE", NOW)).rejects.toBeInstanceOf(ForbiddenError);
    const noAccount = await makeEmployee(db, { firstName: "Utan", lastName: "Konto", withUser: false });
    await expect(addWorkplace(db, w.adam, noAccount.employee.id, "BOLLPLOCKARE", NOW)).rejects.toThrow(/inget konto/);
  });
});

describe("changeOwnPassword", () => {
  it("byter lösenord: det nya gäller, det gamla inte, och bara andra inloggningar avslutas", async () => {
    const w = await world();
    const p = await person(w.adam);
    const mine = await createSession(db, p.userId, "EMPLOYEE");
    await createSession(db, p.userId, "EMPLOYEE"); // en annan enhet
    const sessions = await db.session.findMany({ where: { userId: p.userId } });
    const keep = sessions[0].id;
    await changeOwnPassword(db, { userId: p.userId, sessionId: keep }, { current: p.code, next: "ett-nytt-lösenord-1", confirm: "ett-nytt-lösenord-1" }, NOW);
    expect((await db.session.findMany({ where: { userId: p.userId } })).map((s) => s.id)).toEqual([keep]);
    expect(mine.token).toBeTruthy();
    expect(await authenticate(db, { email: p.email, password: "ett-nytt-lösenord-1", audience: "EMPLOYEE" }, NOW)).toMatchObject({ ok: true });
    expect(await authenticate(db, { email: p.email, password: p.code, audience: "EMPLOYEE" }, NOW)).toMatchObject({ ok: false });
    expect(await db.auditLog.count({ where: { action: "PASSWORD_CHANGED", actorId: p.userId } })).toBe(1);
  });

  it("avvisar fel nuvarande lösenord, svagt, samma, olika bekräftelse, och spärrar efter för många fel", async () => {
    const w = await world();
    const p = await person(w.adam);
    const who = { userId: p.userId, sessionId: "s" };
    const ok = { current: p.code, next: "ett-nytt-lösenord-1", confirm: "ett-nytt-lösenord-1" };
    await expect(changeOwnPassword(db, who, { ...ok, current: "fel-lösenord-123" }, NOW)).rejects.toThrow(/Nuvarande lösenord stämmer inte/);
    await expect(changeOwnPassword(db, who, { ...ok, next: "kort", confirm: "kort" }, NOW)).rejects.toThrow(/minst 12/);
    await expect(changeOwnPassword(db, who, { ...ok, next: "aaaaaaaaaaaaaaaa", confirm: "aaaaaaaaaaaaaaaa" }, NOW)).rejects.toThrow(/enkelt/);
    await expect(changeOwnPassword(db, who, { ...ok, next: p.code, confirm: p.code }, NOW)).rejects.toThrow(/skilja sig/);
    await expect(changeOwnPassword(db, who, { ...ok, confirm: "något-helt-annat-1" }, NOW)).rejects.toThrow(/inte lika/);
    await expect(changeOwnPassword(db, who, { ...ok, current: "" }, NOW)).rejects.toThrow(/nuvarande/);
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) await changeOwnPassword(db, who, { ...ok, current: "fel-lösenord-123" }, NOW).catch(() => undefined);
    await expect(changeOwnPassword(db, who, ok, NOW)).rejects.toThrow(/För många/);
    expect((await db.user.findUniqueOrThrow({ where: { id: p.userId } })).lockedUntil).not.toBeNull();
  });
});
