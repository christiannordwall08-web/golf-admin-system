import { beforeEach, describe, expect, it } from "vitest";
import { listMyNotifications } from "@/server/services/notifications";
import { listOpenShiftsForEmployee } from "@/server/services/open-shifts";
import { createShift } from "@/server/services/shifts";
import { reportSickForDay } from "@/server/services/time-off";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-25T09:00:00Z"); // 10:00 i Stockholm
const DAY = "2026-11-25";

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const erik = await makeEmployee(db, { firstName: "Erik", lastName: "X", category: "GOLFSHOP" });
  const olle = await makeEmployee(db, { firstName: "Olle", lastName: "X", category: "GOLFSHOP" });
  return { adminUser, admin, erik, olle, eAct: { id: erik.user!.id, role: "GOLFSHOP" } as const };
}

describe("sjukanmälan", () => {
  it("släpper ej påbörjade pass, lämnar påbörjade, sparar ingen orsak och notifierar Admin och kollegor", async () => {
    const w = await world();
    const morning = await createShift(db, w.admin, { employeeId: w.erik.employee.id, date: DAY, from: "08:00", to: "10:00", publish: true, now: new Date("2026-11-20T10:00:00Z") });
    const later = await createShift(db, w.admin, { employeeId: w.erik.employee.id, date: DAY, from: "13:00", to: "17:00", publish: true, now: new Date("2026-11-20T10:00:00Z") });
    const r = await reportSickForDay(db, w.eAct, { category: "GOLFSHOP", day: "today" }, NOW);
    expect(r).toMatchObject({ releasedShifts: 1, startedShifts: 1, alreadyReported: false });
    const shifts = await db.shift.findMany({ where: { assignedEmployeeId: w.erik.employee.id } });
    expect(shifts.find((s) => s.id === (later as { shiftId: string }).shiftId)?.workStatus).toBe("CANCELLED");
    expect(shifts.find((s) => s.id === (morning as { shiftId: string }).shiftId)?.workStatus).not.toBe("CANCELLED");
    expect(await db.openShift.count()).toBe(1);
    const req = await db.timeOffRequest.findFirstOrThrow({ where: { employeeId: w.erik.employee.id } });
    expect(req).toMatchObject({ kind: "UNAVAILABLE", status: "APPROVED", note: null });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "ABSENCE_REPORTED_SAME_DAY" } });
    expect(JSON.stringify(audit)).not.toMatch(/sjuk|diagnos|orsak/i);
    expect((await listMyNotifications(db, w.adminUser.id)).some((n) => n.type === "TIME_OFF_REQUESTED")).toBe(true);
    expect((await listMyNotifications(db, w.olle.user!.id)).some((n) => n.type === "OPEN_SHIFT_POSTED")).toBe(true);
    expect((await listOpenShiftsForEmployee(db, { id: w.olle.user!.id, role: "GOLFSHOP" }, "GOLFSHOP", NOW)).length).toBe(1);
  });

  it("dubbelklick (även samtidigt) ger ingen dublett", async () => {
    const w = await world();
    await createShift(db, w.admin, { employeeId: w.erik.employee.id, date: "2026-11-26", from: "13:00", to: "17:00", publish: true, now: new Date("2026-11-20T10:00:00Z") });
    const rs = await Promise.all([1, 2].map(() => reportSickForDay(db, w.eAct, { category: "GOLFSHOP", day: "tomorrow" }, NOW)));
    expect(rs.filter((x) => !x.alreadyReported).length).toBe(1);
    expect(await db.timeOffRequest.count()).toBe(1);
    expect(await db.openShift.count()).toBe(1);
    expect(await db.auditLog.count({ where: { action: "ABSENCE_REPORTED_SAME_DAY" } })).toBe(1);
    expect((await reportSickForDay(db, w.eAct, { category: "GOLFSHOP", day: "tomorrow" }, NOW)).alreadyReported).toBe(true);
  });

  it("kräver anställning i gruppen och ger ingen tid eller utbetalning", async () => {
    const w = await world();
    await expect(reportSickForDay(db, w.eAct, { category: "BOLLPLOCKARE", day: "today" }, NOW)).rejects.toThrow();
    await reportSickForDay(db, w.eAct, { category: "GOLFSHOP", day: "today" }, NOW);
    expect(await db.workTimeEntry.count()).toBe(0);
  });
});
