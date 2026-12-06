import { beforeEach, describe, expect, it } from "vitest";
import { ValidationError } from "@/server/errors";
import { listMyNotifications } from "@/server/services/notifications";
import { assignOpenShift, assignOpenShiftTo, claimOpenShift, createOpenShift, listOpenShiftCandidates } from "@/server/services/open-shifts";
import { createShift } from "@/server/services/shifts";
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

describe("godkänd ledighet: personens pass blir lediga pass", () => {
  it("publicerade pass ställs in och läggs ut som lediga pass, utkast ställs bara in, kollegan får notis", async () => {
    const w = await world();
    const published = await createShift(db, w.admin, { employeeId: w.erik.employee.id, date: DAY, from: "11:00", to: "15:00", publish: true, now: NOW });
    const draft = await createShift(db, w.admin, { employeeId: w.erik.employee.id, date: "2026-11-26", from: "11:00", to: "15:00", publish: false, now: NOW });
    if (!published.ok || !draft.ok) throw new Error("shift");
    const r = await createTimeOffRequest(db, w.eAct, { category: "GOLFSHOP", kind: "VACATION", startDate: DAY, endDate: "2026-11-26" }, NOW);

    const res = await decideTimeOffRequest(db, w.admin, r.id, { approve: true, releaseShifts: true }, NOW);
    expect(res).toEqual({ cancelledShifts: 2, releasedShifts: 1 });
    expect((await db.shift.findUniqueOrThrow({ where: { id: published.shiftId } })).workStatus).toBe("CANCELLED");
    expect((await db.shift.findUniqueOrThrow({ where: { id: draft.shiftId } })).workStatus).toBe("CANCELLED");

    const open = await db.openShift.findMany();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ category: "GOLFSHOP", status: "OPEN", localDate: new Date(`${DAY}T00:00:00Z`) });
    expect((await listMyNotifications(db, w.olle.user!.id)).some((n) => n.type === "OPEN_SHIFT_POSTED")).toBe(true);
    expect((await listMyNotifications(db, w.erik.user!.id)).some((n) => n.type === "OPEN_SHIFT_POSTED")).toBe(false);
    expect((await listMyNotifications(db, w.erik.user!.id)).find((n) => n.type === "TIME_OFF_DECIDED")?.body).toMatch(/2 pass/);

    // Olle kan ta passet direkt (förvalt först till kvarn)
    expect(await claimOpenShift(db, w.oAct, open[0]!.id, NOW)).toMatchObject({ assigned: true });
  });

  it("utan releaseShifts (och vid nej) rörs inga pass", async () => {
    const w = await world();
    const s = await createShift(db, w.admin, { employeeId: w.erik.employee.id, date: DAY, from: "11:00", to: "15:00", publish: true, now: NOW });
    if (!s.ok) throw new Error("shift");
    const r1 = await leave(w.eAct);
    expect(await decideTimeOffRequest(db, w.admin, r1.id, { approve: true }, NOW)).toEqual({ cancelledShifts: 0, releasedShifts: 0 });
    expect((await db.shift.findUniqueOrThrow({ where: { id: s.shiftId } })).workStatus).toBe("SCHEDULED");
    expect(await db.openShift.count()).toBe(0);
  });

  it("pass som redan börjat rörs inte", async () => {
    const w = await world();
    const s = await createShift(db, w.admin, { employeeId: w.erik.employee.id, date: DAY, from: "11:00", to: "15:00", publish: true, now: NOW });
    if (!s.ok) throw new Error("shift");
    const r = await leave(w.eAct);
    const during = new Date("2026-11-25T11:00:00Z"); // 12.00 svensk tid, passet pågår
    expect(await decideTimeOffRequest(db, w.admin, r.id, { approve: true, releaseShifts: true }, during)).toEqual({ cancelledShifts: 0, releasedShifts: 0 });
  });
});

describe("Jag väljer: Admin ger passet direkt", () => {
  it("listan visar alla i gruppen, de som kan först; den som inte anmält sig måste bekräfta passet", async () => {
    const w = await world();
    const pia = await makeEmployee(db, { firstName: "Pia", lastName: "X", category: "GOLFSHOP" });
    await createShift(db, w.admin, { employeeId: pia.employee.id, date: DAY, from: "12:00", to: "16:00", publish: true, now: NOW });
    const { id } = await w.post(false);
    await claimOpenShift(db, w.oAct, id, NOW);

    const list = await listOpenShiftCandidates(db, w.admin, id, NOW);
    expect(list.map((c) => c.name.split(" ")[0])).toEqual(["Olle", "Erik", "Pia"]);
    expect(list[0]).toMatchObject({ claimed: true, blockedBy: null });
    expect(list[2]?.blockedBy).toMatch(/krockar/);
    await expect(assignOpenShiftTo(db, w.admin, id, pia.employee.id, NOW)).rejects.toBeInstanceOf(ValidationError);
    await expect(listOpenShiftCandidates(db, w.eAct, id, NOW)).rejects.toThrow();

    const { shiftId } = await assignOpenShiftTo(db, w.admin, id, w.erik.employee.id, NOW);
    const shift = await db.shift.findUniqueOrThrow({ where: { id: shiftId }, include: { approvals: true } });
    expect(shift.assignedEmployeeId).toBe(w.erik.employee.id);
    expect(shift.approvalStatus).toBe("PENDING");
    expect(shift.approvals).toHaveLength(0);
    // Olle hade anmält sig men fick inte passet
    expect((await db.openShiftClaim.findFirstOrThrow({ where: { openShiftId: id, employeeId: w.olle.employee.id } })).status).toBe("REJECTED");
  });

  it("ger Admin passet till den som anmält sig räknas det som godkänt av personen", async () => {
    const w = await world();
    const { id } = await w.post(false);
    await claimOpenShift(db, w.oAct, id, NOW);
    const { shiftId } = await assignOpenShiftTo(db, w.admin, id, w.olle.employee.id, NOW);
    expect((await db.shift.findUniqueOrThrow({ where: { id: shiftId } })).approvalStatus).toBe("APPROVED");
  });
});
