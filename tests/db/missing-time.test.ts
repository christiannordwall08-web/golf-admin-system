import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { listWorkEntries } from "@/modules/bollplockare/server/reports";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/errors";
import { countShiftsWithoutTime, listShiftsWithoutTime, lockPayrollMonth, resolveShiftWithoutTime } from "@/server/services/payroll";
import { makeAdmin, makeEmployee, makeShift, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-24T11:00:00Z");

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const bo = await makeEmployee(db, { firstName: "Bo", lastName: "Boll", category: "BOLLPLOCKARE" });
  await db.payRate.create({ data: { employeeId: bo.employee.id, hourlyRateOre: 12_000, validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
  const shift = (date: string, over: Partial<Parameters<typeof makeShift>[1]> = {}) =>
    makeShift(db, { employeeId: bo.employee.id, createdById: admin.id, date, from: "16:00", to: "20:00", category: "BOLLPLOCKARE", publicationStatus: "PUBLISHED", ...over });
  return { admin, bo, shift, member: { id: bo.user!.id, role: "BOLLPLOCKARE" as const } };
}

describe("pass som saknar tid", () => {
  it("hittas via passet (ingen incheckning = ingen rad), men inte inställda, frånvarande, framtida eller redan registrerade pass", async () => {
    const w = await world();
    const missing = await w.shift("2026-10-05");
    await w.shift("2026-10-06", { workStatus: "ABSENT" });
    await w.shift("2026-10-07", { publicationStatus: "DRAFT" });
    await w.shift("2026-12-01"); // inte slut än
    const withEntry = await w.shift("2026-10-08");
    await db.workTimeEntry.create({
      data: { shiftId: withEntry.id, employeeId: w.bo.employee.id, workDate: dateStringToDbDate("2026-10-08"), category: "BOLLPLOCKARE", source: "GPS", scheduledStartsAt: withEntry.startsAt, scheduledEndsAt: withEntry.endsAt, scheduledMinutes: 240, registeredMinutes: 0 },
    });
    const list = await listShiftsWithoutTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    expect(list.map((x) => [x.shiftId, x.employeeName, x.category])).toEqual([[missing.id, "Bo Boll", "BOLLPLOCKARE"]]);
    expect(await countShiftsWithoutTime(db, { from: "2026-10-01", to: "2026-10-31" }, NOW)).toBe(1);
    await expect(listShiftsWithoutTime(db, w.member, { from: "2026-10-01", to: "2026-10-31" }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("Godkänn lägger in tiden som godkänd i ett steg, med källa ADMIN_MANUAL och revisionslogg", async () => {
    const w = await world();
    const s = await w.shift("2026-10-05");
    const r = await resolveShiftWithoutTime(db, w.admin, { shiftId: s.id, didNotWork: false, startTime: "16:00", endTime: "19:30", now: NOW });
    expect(r).toEqual({ result: "ADDED", minutes: 210 });
    const entry = await db.workTimeEntry.findUniqueOrThrow({ where: { shiftId: s.id } });
    expect(entry).toMatchObject({ source: "ADMIN_MANUAL", status: "APPROVED", registeredMinutes: 210, approvedMinutes: 210, approvedById: w.admin.id, employeeId: w.bo.employee.id });
    expect(await db.auditLog.count({ where: { action: "WORKTIME_ADDED_BY_ADMIN", entityId: entry.id } })).toBe(1);
    // Syns i rapporten som godkänd och räknas som lön direkt.
    const rows = await listWorkEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31", status: "ALL" });
    expect(rows).toHaveLength(1);
    expect(await countShiftsWithoutTime(db, { from: "2026-10-01", to: "2026-10-31" }, NOW)).toBe(0);
  });

  it("Jobbade inte markerar passet som frånvaro (ingen tid) och loggar det", async () => {
    const w = await world();
    const s = await w.shift("2026-10-05");
    expect(await resolveShiftWithoutTime(db, w.admin, { shiftId: s.id, didNotWork: true, now: NOW })).toEqual({ result: "NOT_WORKED", minutes: 0 });
    expect((await db.shift.findUniqueOrThrow({ where: { id: s.id } })).workStatus).toBe("ABSENT");
    expect(await db.workTimeEntry.count()).toBe(0);
    expect(await db.auditLog.count({ where: { action: "SHIFT_MARKED_NOT_WORKED", entityId: s.id } })).toBe(1);
    await expect(resolveShiftWithoutTime(db, w.admin, { shiftId: s.id, didNotWork: true, now: NOW })).rejects.toBeInstanceOf(ConflictError);
  });

  it("avvisar orimliga tider, framtida pass, andra roller och låsta månader", async () => {
    const w = await world();
    const s = await w.shift("2026-10-05");
    const add = (o: Partial<{ startTime: string; endTime: string }>) => resolveShiftWithoutTime(db, w.admin, { shiftId: s.id, didNotWork: false, startTime: "16:00", endTime: "19:00", now: NOW, ...o });
    await expect(add({ startTime: "25:00" })).rejects.toBeInstanceOf(ValidationError);
    await expect(add({ startTime: "", endTime: "" })).rejects.toBeInstanceOf(ValidationError);
    await expect(add({ startTime: "06:00", endTime: "05:00" })).rejects.toThrow(/högst 16 timmar/);
    await expect(resolveShiftWithoutTime(db, w.member, { shiftId: s.id, didNotWork: true, now: NOW })).rejects.toBeInstanceOf(ForbiddenError);
    const future = await w.shift("2026-12-01");
    await expect(resolveShiftWithoutTime(db, w.admin, { shiftId: future.id, didNotWork: true, now: NOW })).rejects.toThrow(/inte slut/);
    await db.monthlyPayrollReport.create({ data: { year: 2026, month: 10, status: "LOCKED" } });
    await expect(add({})).rejects.toBeInstanceOf(ConflictError);
  });

  it("en månad kan inte stängas förrän varje pass har fått ett beslut", async () => {
    const w = await world();
    const s = await w.shift("2026-10-05");
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)).rejects.toThrow(/1 pass saknar tid/);
    await resolveShiftWithoutTime(db, w.admin, { shiftId: s.id, didNotWork: true, now: NOW });
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)).resolves.toMatchObject({ lines: 0 });
  });
});
