import { beforeEach, describe, expect, it } from "vitest";
import { ValidationError } from "@/server/errors";
import { createOpenShift, listOpenShiftCandidates, updateSchedulingSettings } from "@/server/services/open-shifts";
import { createShift, isOverlapViolation, updateShift } from "@/server/services/shifts";
import { createSwapRequest, getSwapDetail, respondToSwap } from "@/server/services/swaps";
import { createTimeOffRequest, decideTimeOffRequest, listTimeOffForAdmin, timeOffOn } from "@/server/services/time-off";
import { makeAdmin, makeEmployee, makeShift, resetDb, testDb } from "./helpers";

/**
 * En person med två jobb (golfshop + bollplockare) har två Employee-rader med samma userId. Krockar och ledighet gäller
 * PERSONEN: samma människa kan inte dubbelbokas över anställningarna, varken i tjänsterna eller i databasen.
 */
const db = testDb();
const NOW = new Date("2026-11-20T10:00:00Z");
const DAY = "2026-11-28";

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const greta = await makeEmployee(db, { firstName: "Greta", lastName: "Helg", category: "GOLFSHOP" });
  const gretaBoll = await db.employee.create({ data: { userId: greta.user!.id, firstName: "Greta", lastName: "Helg", category: "BOLLPLOCKARE", isTestData: true } });
  const olle = await makeEmployee(db, { firstName: "Olle", lastName: "X", category: "GOLFSHOP" });
  const bo = await makeEmployee(db, { firstName: "Bo", lastName: "Boll", category: "BOLLPLOCKARE" });
  const shop = greta.employee;
  const gAct = { id: greta.user!.id, role: "GOLFSHOP" as const };
  const oAct = { id: olle.user!.id, role: "GOLFSHOP" as const };
  return { admin, adminUser, greta, shop, gretaBoll, olle, bo, gAct, oAct };
}

describe("databasen: Shift_no_overlap_per_person", () => {
  it("nekar ett pass som krockar med samma persons pass i den andra anställningen", async () => {
    const w = await world();
    await makeShift(db, { employeeId: w.shop.id, createdById: w.adminUser.id, date: DAY, from: "11:00", to: "15:00" });
    const err = await makeShift(db, { employeeId: w.gretaBoll.id, createdById: w.adminUser.id, date: DAY, from: "14:00", to: "18:00", category: "BOLLPLOCKARE" }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).toMatch(/Shift_no_overlap_per_person/);
    expect(isOverlapViolation(err)).toBe(true);
  });

  it("tillåter pass efter varandra, inställda pass och andra personer samtidigt", async () => {
    const w = await world();
    await makeShift(db, { employeeId: w.shop.id, createdById: w.adminUser.id, date: DAY, from: "11:00", to: "15:00" });
    await makeShift(db, { employeeId: w.gretaBoll.id, createdById: w.adminUser.id, date: DAY, from: "15:00", to: "19:00", category: "BOLLPLOCKARE" });
    await makeShift(db, { employeeId: w.gretaBoll.id, createdById: w.adminUser.id, date: DAY, from: "12:00", to: "13:00", category: "BOLLPLOCKARE", workStatus: "CANCELLED" });
    await makeShift(db, { employeeId: w.bo.employee.id, createdById: w.adminUser.id, date: DAY, from: "11:00", to: "15:00", category: "BOLLPLOCKARE" });
    expect(await db.shift.count()).toBe(4);
  });

  it("nekar att återställa eller flytta ett pass in i en krock med den andra anställningen", async () => {
    const w = await world();
    await makeShift(db, { employeeId: w.shop.id, createdById: w.adminUser.id, date: DAY, from: "11:00", to: "15:00" });
    const cancelled = await makeShift(db, { employeeId: w.gretaBoll.id, createdById: w.adminUser.id, date: DAY, from: "12:00", to: "13:00", category: "BOLLPLOCKARE", workStatus: "CANCELLED" });
    await expect(db.shift.update({ where: { id: cancelled.id }, data: { workStatus: "SCHEDULED" } })).rejects.toThrow(/Shift_no_overlap_per_person/);
    const bos = await makeShift(db, { employeeId: w.bo.employee.id, createdById: w.adminUser.id, date: DAY, from: "12:00", to: "13:00", category: "BOLLPLOCKARE" });
    await expect(db.shift.update({ where: { id: bos.id }, data: { assignedEmployeeId: w.gretaBoll.id } })).rejects.toThrow(/Shift_no_overlap_per_person/);
  });

  it("nekar att koppla en anställning till ett konto om passen då skulle krocka", async () => {
    const w = await world();
    const loose = await makeEmployee(db, { firstName: "Lös", lastName: "Boll", category: "BOLLPLOCKARE", withUser: false });
    await makeShift(db, { employeeId: w.shop.id, createdById: w.adminUser.id, date: DAY, from: "11:00", to: "15:00" });
    await makeShift(db, { employeeId: loose.employee.id, createdById: w.adminUser.id, date: DAY, from: "12:00", to: "16:00", category: "BOLLPLOCKARE" });
    // Gretas befintliga bollplockaranställning tas bort ur bilden genom att den aldrig får pass; den nya kopplingen ska nekas.
    await db.employee.update({ where: { id: w.gretaBoll.id }, data: { userId: null } });
    await expect(db.employee.update({ where: { id: loose.employee.id }, data: { userId: w.greta.user!.id } })).rejects.toThrow(/Shift_no_overlap_per_person/);
  });
});

describe("tjänsterna: krockar gäller personen", () => {
  it("createShift och updateShift säger att personen redan jobbar i den andra gruppen", async () => {
    const w = await world();
    await makeShift(db, { employeeId: w.gretaBoll.id, createdById: w.adminUser.id, date: DAY, from: "14:00", to: "18:00", category: "BOLLPLOCKARE" });
    const r = await createShift(db, w.admin, { employeeId: w.shop.id, date: DAY, from: "11:00", to: "15:00", now: NOW });
    expect(r).toMatchObject({ ok: false, needsConfirm: false });
    expect(!r.ok && r.issues).toEqual([expect.objectContaining({ code: "OVERLAP", message: "Personen har redan ett pass som bollplockare samtidigt." })]);

    const fine = await createShift(db, w.admin, { employeeId: w.shop.id, date: DAY, from: "09:00", to: "14:00", now: NOW });
    expect(fine).toMatchObject({ ok: true });
    if (!fine.ok) return;
    const moved = await updateShift(db, w.admin, fine.shiftId, { employeeId: w.shop.id, date: DAY, from: "10:00", to: "15:00", expectedVersion: 1, now: NOW });
    expect(!moved.ok && moved.issues.map((i) => i.code)).toEqual(["OVERLAP"]);
  });

  it("ledighet som golfshopsanställd varnar när personen schemaläggs som bollplockare, och släpper pass i båda anställningarna", async () => {
    const w = await world();
    const shopShift = await makeShift(db, { employeeId: w.shop.id, createdById: w.adminUser.id, date: DAY, from: "11:00", to: "15:00", publicationStatus: "PUBLISHED" });
    const ballShift = await makeShift(db, { employeeId: w.gretaBoll.id, createdById: w.adminUser.id, date: DAY, from: "18:00", to: "21:00", category: "BOLLPLOCKARE", publicationStatus: "PUBLISHED" });
    const req = await createTimeOffRequest(db, w.gAct, { category: "GOLFSHOP", kind: "VACATION", startDate: DAY, endDate: DAY }, NOW);
    expect(await timeOffOn(db, w.gretaBoll.id, DAY)).toMatchObject({ status: "PENDING", kind: "VACATION" });

    const overview = await listTimeOffForAdmin(db, w.admin, NOW);
    expect(overview.pending[0].conflicts.map((c) => [c.shiftId, c.category, c.outcome])).toEqual([
      [shopShift.id, "GOLFSHOP", "RELEASE"],
      [ballShift.id, "BOLLPLOCKARE", "RELEASE"],
    ]);

    const res = await decideTimeOffRequest(db, w.admin, req.id, { approve: true, releaseShifts: true }, NOW);
    expect(res).toEqual({ cancelledShifts: 2, releasedShifts: 2 });
    expect((await db.shift.findUniqueOrThrow({ where: { id: ballShift.id } })).workStatus).toBe("CANCELLED");
    expect(await db.openShift.count({ where: { category: "BOLLPLOCKARE" } })).toBe(1);
  });

  it("lediga pass: personen spärras av sitt pass och sin ledighet i den andra anställningen", async () => {
    const w = await world();
    const os = await createOpenShift(db, w.admin, { category: "GOLFSHOP", date: DAY, from: "11:00", to: "15:00", autoAssign: false, now: NOW });
    if (!os.ok) throw new Error("open shift");
    await makeShift(db, { employeeId: w.gretaBoll.id, createdById: w.adminUser.id, date: DAY, from: "14:00", to: "18:00", category: "BOLLPLOCKARE" });
    const greta = (await listOpenShiftCandidates(db, w.admin, os.id, NOW)).find((c) => c.employeeId === w.shop.id);
    expect(greta?.blockedBy).not.toBeNull();

    // Ledighet ansökt som bollplockare spärrar ett ledigt golfshoppass samma dag.
    const os2 = await createOpenShift(db, w.admin, { category: "GOLFSHOP", date: "2026-11-30", from: "11:00", to: "15:00", autoAssign: false, now: NOW });
    if (!os2.ok) throw new Error("open shift 2");
    await createTimeOffRequest(db, { id: w.greta.user!.id, role: "BOLLPLOCKARE" }, { category: "BOLLPLOCKARE", kind: "UNAVAILABLE", startDate: "2026-11-30", endDate: "2026-11-30" }, NOW);
    const onLeave = (await listOpenShiftCandidates(db, w.admin, os2.id, NOW)).find((c) => c.employeeId === w.shop.id);
    expect(onLeave?.blockedBy).not.toBeNull();
    expect((await listOpenShiftCandidates(db, w.admin, os2.id, NOW)).find((c) => c.employeeId === w.olle.employee.id)?.blockedBy).toBeNull();
  });
});

describe("passbyten och ledighet", () => {
  it("en förfrågan till en kollega med ledighet den dagen nekas direkt", async () => {
    const w = await world();
    const s = await createShift(db, w.admin, { employeeId: w.olle.employee.id, date: DAY, from: "11:00", to: "15:00", publish: true, now: NOW });
    if (!s.ok) throw new Error("shift");
    await createTimeOffRequest(db, w.gAct, { category: "GOLFSHOP", kind: "VACATION", startDate: DAY, endDate: DAY }, NOW);
    await expect(createSwapRequest(db, w.oAct, { shiftId: s.shiftId, kind: "DIRECT", proposedEmployeeId: w.shop.id, reason: "Tandläkare", now: NOW })).rejects.toThrow(/ledighet/);
  });

  it("ledighet efter förfrågan: inget automatiskt godkännande, Admin ser en varning", async () => {
    const w = await world();
    await updateSchedulingSettings(db, w.admin, { autoApproveSwaps: true, openShiftAutoAssignDefault: true });
    const s = await createShift(db, w.admin, { employeeId: w.olle.employee.id, date: DAY, from: "11:00", to: "15:00", publish: true, now: NOW });
    if (!s.ok) throw new Error("shift");
    const { id } = await createSwapRequest(db, w.oAct, { shiftId: s.shiftId, kind: "DIRECT", proposedEmployeeId: w.shop.id, reason: "Tandläkare", now: NOW });
    await createTimeOffRequest(db, w.gAct, { category: "GOLFSHOP", kind: "VACATION", startDate: DAY, endDate: DAY }, NOW);
    await respondToSwap(db, w.gAct, id, { accept: true, now: NOW });
    expect((await db.shiftSwapRequest.findUniqueOrThrow({ where: { id } })).status).toBe("AWAITING_ADMIN");
    expect((await db.shift.findUniqueOrThrow({ where: { id: s.shiftId } })).assignedEmployeeId).toBe(w.olle.employee.id);
    const detail = await getSwapDetail(db, w.admin, id);
    expect(detail.warnings).toEqual([expect.stringMatching(/Greta Helg har ledighet/)]);
    expect(detail.canDecide).toBe(true);
  });

  it("ValidationError används för ledighetsspärren", async () => {
    const w = await world();
    const s = await createShift(db, w.admin, { employeeId: w.olle.employee.id, date: DAY, from: "11:00", to: "15:00", publish: true, now: NOW });
    if (!s.ok) throw new Error("shift");
    await createTimeOffRequest(db, w.gAct, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: DAY, endDate: DAY }, NOW);
    await expect(createSwapRequest(db, w.oAct, { shiftId: s.shiftId, kind: "DIRECT", proposedEmployeeId: w.shop.id, reason: "Tandläkare", now: NOW })).rejects.toBeInstanceOf(ValidationError);
  });
});
