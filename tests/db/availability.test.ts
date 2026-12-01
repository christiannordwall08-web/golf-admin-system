import { beforeEach, describe, expect, it } from "vitest";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { getAvailabilityForAdmin, getMyAvailability, saveMyAvailability } from "@/server/services/availability";
import { listMyNotifications } from "@/server/services/notifications";
import { runScheduleSweeps } from "@/server/services/schedule-flow";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-12T10:00:00Z");
const DEC = { category: "GOLFSHOP" as const, year: 2026, month: 12 };

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const erik = await makeEmployee(db, { firstName: "Erik", lastName: "X", category: "GOLFSHOP" });
  const olle = await makeEmployee(db, { firstName: "Olle", lastName: "X", category: "GOLFSHOP" });
  const bo = await makeEmployee(db, { firstName: "Bo", lastName: "Boll", category: "BOLLPLOCKARE" });
  const act = (u: { id: string }, role: "GOLFSHOP" | "BOLLPLOCKARE" = "GOLFSHOP") => ({ id: u.id, role });
  return { admin, adminUser, erik, olle, bo, eAct: act(erik.user!), oAct: act(olle.user!), bAct: act(bo.user!, "BOLLPLOCKARE") };
}

describe("önskemål inför en månad", () => {
  it("sparar dagar och önskat antal pass, kan ändras, och 'kan inte' går före 'gärna'", async () => {
    const w = await world();
    const saved = await saveMyAvailability(db, w.eAct, { ...DEC, cannot: ["2026-12-24", "2026-12-25", "2026-12-24"], prefer: ["2026-12-05", "2026-12-25"], wantedShifts: 6, note: " Hellre helger " }, NOW);
    expect(saved).toMatchObject({ cannot: ["2026-12-24", "2026-12-25"], prefer: ["2026-12-05"], wantedShifts: 6, note: "Hellre helger" });
    expect(await getMyAvailability(db, w.eAct, "GOLFSHOP", 2026, 12)).toMatchObject({ cannot: ["2026-12-24", "2026-12-25"], wantedShifts: 6 });
    await saveMyAvailability(db, w.eAct, { ...DEC, cannot: [], prefer: ["2026-12-06"], wantedShifts: null }, NOW);
    const again = await getMyAvailability(db, w.eAct, "GOLFSHOP", 2026, 12);
    expect([again.cannot, again.prefer, again.wantedShifts]).toEqual([[], ["2026-12-06"], null]);
    expect(await db.availabilitySubmission.count()).toBe(1); // ändrat, inte tillagt
    expect(await db.auditLog.count({ where: { action: "AVAILABILITY_SUBMITTED" } })).toBe(2);
  });

  it("avvisar dagar utanför månaden, avslutade månader, orimliga tal och för långa kommentarer", async () => {
    const w = await world();
    const base = { ...DEC, cannot: [], prefer: [] };
    await expect(saveMyAvailability(db, w.eAct, { ...base, cannot: ["2027-01-02"] }, NOW)).rejects.toThrow(/inte i den valda månaden|ligger inte/);
    await expect(saveMyAvailability(db, w.eAct, { ...base, cannot: ["inte-ett-datum"] }, NOW)).rejects.toBeInstanceOf(ValidationError);
    await expect(saveMyAvailability(db, w.eAct, { ...base, month: 10 }, NOW)).rejects.toThrow(/redan slut/);
    await expect(saveMyAvailability(db, w.eAct, { ...base, wantedShifts: 40 }, NOW)).rejects.toThrow(/0 och 31/);
    await expect(saveMyAvailability(db, w.eAct, { ...base, note: "x".repeat(301) }, NOW)).rejects.toThrow(/300/);
  });

  it("man ser bara sina egna önskemål, och bara i grupper man jobbar i", async () => {
    const w = await world();
    await saveMyAvailability(db, w.eAct, { ...DEC, cannot: ["2026-12-24"], prefer: [] }, NOW);
    expect((await getMyAvailability(db, w.oAct, "GOLFSHOP", 2026, 12)).cannot).toEqual([]); // Olle ser inte Eriks
    await expect(getMyAvailability(db, w.bAct, "GOLFSHOP", 2026, 12)).rejects.toBeInstanceOf(ForbiddenError); // bollplockare i golfshopen
    await expect(saveMyAvailability(db, { id: w.adminUser.id, role: "ADMIN" }, { ...DEC, cannot: [], prefer: [] }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("Admin ser alla i gruppen, även de som inte lämnat något, och inga andra grupper", async () => {
    const w = await world();
    await saveMyAvailability(db, w.eAct, { ...DEC, cannot: ["2026-12-24"], prefer: ["2026-12-05"], wantedShifts: 4 }, NOW);
    const rows = await getAvailabilityForAdmin(db, w.admin, DEC);
    expect(rows.map((r) => [r.name, r.submitted])).toEqual([["Erik X", true], ["Olle X", false]]);
    expect(rows[0]).toMatchObject({ cannot: ["2026-12-24"], prefer: ["2026-12-05"], wantedShifts: 4 });
    await expect(getAvailabilityForAdmin(db, w.eAct, DEC)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("databasen vägrar en ogiltig månad eller ett orimligt antal", async () => {
    const w = await world();
    const data = { employeeId: w.erik.employee.id, updatedAt: NOW, cannotDates: [], preferDates: [] };
    await expect(db.availabilitySubmission.create({ data: { ...data, year: 2026, month: 13 } })).rejects.toThrow();
    await expect(db.availabilitySubmission.create({ data: { ...data, year: 2026, month: 12, wantedShifts: 99 } })).rejects.toThrow();
  });
});

describe("uppmaning att lämna önskemål", () => {
  it("personalen får en uppmaning en gång per månad, bara om de inte redan lämnat något", async () => {
    const w = await world();
    await saveMyAvailability(db, w.oAct, { ...DEC, cannot: [], prefer: [] }, NOW); // Olle har redan lämnat
    const r1 = await runScheduleSweeps(db, NOW);
    expect(r1.availabilityRequested).toBe(2); // Erik och Bo
    expect((await listMyNotifications(db, w.erik.user!.id)).find((n) => n.type === "AVAILABILITY_REQUESTED")?.linkPath).toBe("/golfshop/ledighet");
    expect((await listMyNotifications(db, w.bo.user!.id)).find((n) => n.type === "AVAILABILITY_REQUESTED")?.linkPath).toBe("/bollplockare/ledighet");
    expect((await listMyNotifications(db, w.olle.user!.id)).some((n) => n.type === "AVAILABILITY_REQUESTED")).toBe(false);
    expect((await runScheduleSweeps(db, new Date("2026-11-13T10:00:00Z"))).availabilityRequested).toBe(0); // inte igen
    expect((await runScheduleSweeps(db, new Date("2026-11-20T10:00:00Z"))).availabilityRequested).toBe(0); // efter den 15:e frågar vi inte mer
  });
});
