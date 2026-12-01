import { beforeEach, describe, expect, it } from "vitest";
import { ValidationError } from "@/server/errors";
import { listMyNotifications } from "@/server/services/notifications";
import { assignOpenShift, claimOpenShift, createOpenShift } from "@/server/services/open-shifts";
import { cancelTimeOffRequest, createTimeOffRequest, decideTimeOffRequest } from "@/server/services/time-off";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

/** Lediga pass och ledighet hänger ihop: den som sagt att hen inte kan jobba ska varken få notis eller kunna ta passet. */
const db = testDb();
const NOW = new Date("2026-11-20T10:00:00Z");
const DAY = "2026-11-25";

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const erik = await makeEmployee(db, { firstName: "Erik", lastName: "X", category: "GOLFSHOP" });
  const olle = await makeEmployee(db, { firstName: "Olle", lastName: "X", category: "GOLFSHOP" });
  const act = (u: { id: string }) => ({ id: u.id, role: "GOLFSHOP" }) as const;
  const post = async (autoAssign: boolean) => {
    const r = await createOpenShift(db, admin, { category: "GOLFSHOP", date: DAY, from: "11:00", to: "15:00", autoAssign, now: NOW });
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join());
    return r;
  };
  return { admin, adminUser, erik, olle, eAct: act(erik.user!), oAct: act(olle.user!), post };
}
const leave = (a: { id: string; role: "GOLFSHOP" }) => createTimeOffRequest(db, a, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: DAY, endDate: DAY }, NOW);

describe("lediga pass och ledighet", () => {
  it("den som har ansökt om eller fått ledigt får ingen notis om det lediga passet", async () => {
    const w = await world();
    await leave(w.eAct); // Erik: väntande ledighet
    const { notified } = await w.post(true);
    expect(notified).toBe(1);
    expect((await listMyNotifications(db, w.erik.user!.id)).some((n) => n.type === "OPEN_SHIFT_POSTED")).toBe(false);
    expect((await listMyNotifications(db, w.olle.user!.id)).some((n) => n.type === "OPEN_SHIFT_POSTED")).toBe(true);
  });

  it("man kan inte ta ett ledigt pass en dag man har ledigt, varken väntande eller godkänd", async () => {
    const w = await world();
    const { id } = await w.post(true);
    const r = await leave(w.eAct);
    await expect(claimOpenShift(db, w.eAct, id, NOW)).rejects.toThrow(/ledigt den dagen/);
    await decideTimeOffRequest(db, w.admin, r.id, { approve: true }, NOW);
    await expect(claimOpenShift(db, w.eAct, id, NOW)).rejects.toBeInstanceOf(ValidationError);
    // avbruten ledighet: då går det bra igen
    await cancelTimeOffRequest(db, w.eAct, r.id, NOW);
    expect(await claimOpenShift(db, w.eAct, id, NOW)).toMatchObject({ assigned: true });
  });

  it("Admin kan inte tilldela en intresseanmälan om personen hunnit få ledigt efter anmälan", async () => {
    const w = await world();
    const { id } = await w.post(false);
    expect(await claimOpenShift(db, w.eAct, id, NOW)).toEqual({ assigned: false });
    const claim = await db.openShiftClaim.findFirstOrThrow({ where: { openShiftId: id } });
    const r = await leave(w.eAct);
    await decideTimeOffRequest(db, w.admin, r.id, { approve: true }, NOW);
    await expect(assignOpenShift(db, w.admin, id, claim.id, NOW)).rejects.toThrow(/ledigt den dagen/);
    expect(await db.shift.count({ where: { assignedEmployeeId: w.erik.employee.id } })).toBe(0);
  });
});
