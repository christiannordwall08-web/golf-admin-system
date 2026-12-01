import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { getAdminDashboard } from "@/server/queries/dashboard";
import { getPersonnelOverview } from "@/server/queries/personnel";
import { getEmployeeProfile } from "@/server/queries/profile";
import { scheduleBollplockare } from "@/modules/bollplockare/server/scheduling";
import { getMyMonth } from "@/server/queries/self";
import { NotFoundError } from "@/server/errors";
import { approveAllMyShifts } from "@/server/services/shift-response";
import { setEmploymentStatus } from "@/server/services/employee-admin";
import { createShift } from "@/server/services/shifts";
import { createSwapRequest, decideSwap, getSwapDetail, listColleagueShifts, respondToSwap } from "@/server/services/swaps";
import { makeAdmin, makeEmployee, makeShift, resetDb, testDb } from "./helpers";

/** Fynd från testagenterna som körde appen i webbläsaren (se docs/TESTMANAD.md): här som tester så att de inte kommer tillbaka. */
const db = testDb();
const NOW = new Date("2026-11-24T10:00:00Z");

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const mk = (n: string) => makeEmployee(db, { firstName: n, lastName: "Shop" });
  const [dan, elis, pia] = [await mk("Dan"), await mk("Elis"), await mk("Pia")];
  const act = (u: { id: string }) => ({ id: u.id, role: "GOLFSHOP" as const });
  return { adminUser, admin, dan, elis, pia, dAct: act(dan.user!), eAct: act(elis.user!), pAct: act(pia.user!) };
}

describe("översikter och siffror", () => {
  it("den som slutat under månaden finns kvar i den månadens översikt (så att summan stämmer), men räknas inte som aktiv anställd", async () => {
    const w = await world();
    await makeShift(db, { employeeId: w.pia.employee.id, createdById: w.adminUser.id, date: "2026-10-05", from: "11:00", to: "15:00", publicationStatus: "PUBLISHED" });
    await setEmploymentStatus(db, w.admin, w.pia.employee.id, { status: "INACTIVE", endDate: "2026-10-22" }, NOW);
    const oct = await getPersonnelOverview(db, w.admin, { year: 2026, month: 10, now: NOW });
    expect(oct.rows.map((r) => [r.firstName, r.status])).toContainEqual(["Pia", "INACTIVE"]);
    expect(oct.totals.employees).toBe(2); // Dan och Elis, inte Pia
    const nov = await getPersonnelOverview(db, w.admin, { year: 2026, month: 11, now: NOW });
    expect(nov.rows.map((r) => r.firstName)).not.toContain("Pia"); // slutade före november
  });

  it("en person med två arbetsplatser räknas som en person, och godkänd tid den 31:a hamnar i rätt månad", async () => {
    const w = await world();
    const both = await makeEmployee(db, { firstName: "Greta", lastName: "Dubbel", category: "BOLLPLOCKARE", withUser: false });
    await db.employee.update({ where: { id: both.employee.id }, data: { userId: w.dan.user!.id } }); // Dan jobbar även som bollplockare
    const d = await getAdminDashboard(db, w.admin, NOW);
    expect(d.employees.total).toBe(3); // Dan, Elis, Pia: tre personer men fyra anställningar
    expect(d.employees.golfshop + d.employees.bollplockare).toBe(4);

    // godkänd tid för 31 oktober får inte räknas in i november
    const s = await makeShift(db, { employeeId: w.dan.employee.id, createdById: w.adminUser.id, date: "2026-10-31", from: "11:00", to: "15:00", publicationStatus: "PUBLISHED" });
    await db.workTimeEntry.create({
      data: { shiftId: s.id, employeeId: w.dan.employee.id, workDate: dateStringToDbDate("2026-10-31"), category: "GOLFSHOP", source: "SCHEDULE", status: "APPROVED", scheduledStartsAt: s.startsAt, scheduledEndsAt: s.endsAt, scheduledMinutes: 240, registeredStartsAt: s.startsAt, registeredEndsAt: s.endsAt, registeredMinutes: 240, approvedMinutes: 240, approvedAt: NOW, approvedById: w.adminUser.id },
    });
    expect((await getAdminDashboard(db, w.admin, NOW)).approvedMinutes).toBe(0);
    const mine = await getMyMonth(db, w.dAct, { userId: w.dan.user!.id, employeeId: w.dan.employee.id, year: 2026, month: 10, now: NOW });
    expect(mine.approvedMinutes).toBe(240);
    expect((await getMyMonth(db, w.dAct, { userId: w.dan.user!.id, employeeId: w.dan.employee.id, year: 2026, month: 11, now: NOW })).approvedMinutes).toBe(0);
  });
});

describe("mina pass att bekräfta", () => {
  it("listan gäller alla kommande månader (inte bara den som visas), och 'bekräfta alla' bekräftar dem", async () => {
    const w = await world();
    for (const d of ["2026-11-28", "2026-12-05", "2026-12-12"]) {
      const r = await createShift(db, w.admin, { employeeId: w.dan.employee.id, date: d, from: "11:00", to: "15:00", publish: true, now: NOW });
      expect(r.ok).toBe(true);
    }
    const nov = await getMyMonth(db, w.dAct, { userId: w.dan.user!.id, employeeId: w.dan.employee.id, year: 2026, month: 11, now: NOW });
    expect(nov.shifts).toHaveLength(1); // bara november visas i kalendern
    expect(nov.pendingApprovals).toBe(3);
    expect(nov.pendingShifts.map((s) => s.localDate)).toEqual(["2026-11-28", "2026-12-05", "2026-12-12"]);

    expect(await approveAllMyShifts(db, w.dAct, "GOLFSHOP", NOW)).toBe(3);
    expect((await getMyMonth(db, w.dAct, { userId: w.dan.user!.id, employeeId: w.dan.employee.id, year: 2026, month: 11, now: NOW })).pendingApprovals).toBe(0);
    expect(await approveAllMyShifts(db, w.dAct, "GOLFSHOP", NOW)).toBe(0);
    expect(await approveAllMyShifts(db, w.eAct, "GOLFSHOP", NOW)).toBe(0); // bara de egna
  });
});

describe("passbyten: fynd från golfshop-testaren", () => {
  it("en öppen förfrågan som redan avgjorts går fortfarande att öppna för gruppen (notisen ledde annars till 404), men tråden är bara för deltagarna", async () => {
    const w = await world();
    const s = await createShift(db, w.admin, { employeeId: w.dan.employee.id, date: "2026-12-01", from: "11:00", to: "15:00", publish: true, now: NOW });
    if (!s.ok) throw new Error("setup");
    const { id } = await createSwapRequest(db, w.dAct, { shiftId: s.shiftId, kind: "OPEN", reason: "Läkartid", now: NOW });
    await respondToSwap(db, w.eAct, id, { accept: true, comment: "Jag tar det", now: NOW });
    await decideSwap(db, w.admin, id, { approve: true, now: NOW });

    const seenByPia = await getSwapDetail(db, w.pAct, id); // Pia svarade aldrig men fick notisen
    expect(seenByPia.row).toMatchObject({ status: "APPROVED", colleague: "Elis Shop" });
    expect(seenByPia.messages).toEqual([]);
    expect(seenByPia.canRespond).toBe(false);
    expect((await getSwapDetail(db, w.eAct, id)).messages.length).toBeGreaterThan(0); // deltagare ser tråden

    // en direktförfrågan är fortfarande privat
    const s2 = await createShift(db, w.admin, { employeeId: w.dan.employee.id, date: "2026-12-02", from: "11:00", to: "15:00", publish: true, now: NOW });
    if (!s2.ok) throw new Error("setup");
    const direct = await createSwapRequest(db, w.dAct, { shiftId: s2.shiftId, kind: "DIRECT", proposedEmployeeId: w.elis.employee.id, reason: "Förhinder", now: NOW });
    await expect(getSwapDetail(db, w.pAct, direct.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("pass som redan har en öppen förfrågan föreslås inte som kollegans pass att byta mot", async () => {
    const w = await world();
    const mine = await createShift(db, w.admin, { employeeId: w.dan.employee.id, date: "2026-12-01", from: "11:00", to: "15:00", publish: true, now: NOW });
    const his = await createShift(db, w.admin, { employeeId: w.elis.employee.id, date: "2026-12-08", from: "11:00", to: "15:00", publish: true, now: NOW });
    if (!mine.ok || !his.ok) throw new Error("setup");
    expect((await listColleagueShifts(db, w.dAct, "GOLFSHOP", NOW)).map((x) => x.id)).toContain(his.shiftId);
    await createSwapRequest(db, w.eAct, { shiftId: his.shiftId, kind: "OPEN", reason: "Förhinder", now: NOW });
    expect((await listColleagueShifts(db, w.dAct, "GOLFSHOP", NOW)).map((x) => x.id)).not.toContain(his.shiftId);
  });
});

describe("bollplockares personprofil", () => {
  it("visar registrerad (och godkänd) tid och ersättning i stället för 0, trots pass utan fast sluttid", async () => {
    const w = await world();
    const boll = await makeEmployee(db, { firstName: "Hjalmar", lastName: "Boll", category: "BOLLPLOCKARE" });
    await db.payRate.create({ data: { employeeId: boll.employee.id, hourlyRateOre: 15000, validFrom: dateStringToDbDate("2026-01-01"), createdById: w.adminUser.id } });
    await scheduleBollplockare(db, w.admin, { employeeIds: [boll.employee.id], dates: ["2026-10-06", "2026-10-07", "2026-10-08"], publish: true, now: new Date("2026-09-30T10:00:00Z") });
    const shifts = await db.shift.findMany({ where: { assignedEmployeeId: boll.employee.id }, orderBy: { startsAt: "asc" } });
    expect(shifts).toHaveLength(3);
    // 6 okt: 90 min registrerat, ej godkänt. 7 okt: 120 min registrerat men godkänt som 100. 8 okt: aldrig incheckad.
    const mkEntry = (shiftIdx: number, date: string, registered: number, approved: number | null) =>
      db.workTimeEntry.create({
        data: {
          shiftId: shifts[shiftIdx].id, employeeId: boll.employee.id, workDate: dateStringToDbDate(date), category: "BOLLPLOCKARE", source: "GPS",
          status: approved === null ? "PRELIMINARY" : "APPROVED", scheduledStartsAt: shifts[shiftIdx].startsAt, scheduledEndsAt: shifts[shiftIdx].endsAt, scheduledMinutes: 0,
          registeredStartsAt: shifts[shiftIdx].startsAt, registeredEndsAt: new Date(shifts[shiftIdx].startsAt.getTime() + registered * 60_000), registeredMinutes: registered,
          approvedMinutes: approved, ...(approved === null ? {} : { approvedAt: NOW, approvedById: w.adminUser.id }),
        },
      });
    await mkEntry(0, "2026-10-06", 90, null);
    await mkEntry(1, "2026-10-07", 120, 100);

    const p = await getEmployeeProfile(db, w.admin, boll.employee.id, { year: 2026, month: 10, now: NOW });
    expect(p.summary.completedMinutes).toBe(90 + 100); // godkänd tid vinner över registrerad
    expect(p.estimatedCompensationOre).toBe(Math.round((190 * 15000) / 60)); // 47 500 öre
    const byDate = Object.fromEntries(p.shifts.map((x) => [x.localDate, x]));
    expect(byDate["2026-10-06"]).toMatchObject({ openEnded: true, workedMinutes: 90, minutes: 90 });
    expect(byDate["2026-10-07"]).toMatchObject({ workedMinutes: 100, minutes: 100, estimatedCompensationOre: 25000 });
    expect(byDate["2026-10-08"]).toMatchObject({ workedMinutes: null, minutes: 0, estimatedCompensationOre: null });
    // samma siffror som i personallistan
    const overview = await getPersonnelOverview(db, w.admin, { year: 2026, month: 10, now: NOW });
    const row = overview.rows.find((r) => r.employeeId === boll.employee.id)!;
    expect([row.completedMinutes, row.estimatedCompensationOre]).toEqual([p.summary.completedMinutes, p.estimatedCompensationOre]);
  });
});
