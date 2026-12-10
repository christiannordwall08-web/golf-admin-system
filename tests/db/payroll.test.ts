import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { approveWorkEntry, correctWorkEntry, listWorkEntries } from "@/modules/bollplockare/server/reports";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/errors";
import { approveAllCleanEntries, countUnregisteredShifts, getPayrollMonth, lockPayrollMonth, registerScheduledTime, reopenPayrollMonth } from "@/server/services/payroll";
import { cancelShift, createShift, restoreShift, updateShift } from "@/server/services/shifts";
import { makeAdmin, makeEmployee, makeShift, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-24T11:00:00Z");

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const gun = await makeEmployee(db, { firstName: "Gun", lastName: "Golf" });
  const per = await makeEmployee(db, { firstName: "Per", lastName: "Pass" });
  const fast = await makeEmployee(db, { firstName: "Fia", lastName: "Fast" });
  await db.employee.update({ where: { id: fast.employee.id }, data: { hourlyPaid: false, fixedSalary: true } });
  for (const e of [gun, fast]) {
    await db.payRate.create({ data: { employeeId: e.employee.id, hourlyRateOre: 15_000, validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
  }
  const shift = (employeeId: string, date: string, over: Partial<Parameters<typeof makeShift>[1]> = {}) =>
    makeShift(db, { employeeId, createdById: admin.id, date, from: "11:00", to: "15:00", publicationStatus: "PUBLISHED", ...over });
  return { admin, gun, per, fast, shift, member: { id: gun.user!.id, role: "GOLFSHOP" as const } };
}

describe("registerScheduledTime – Golfshops tid från schemat", () => {
  it("skapar en preliminär registrering per avslutat, publicerat, ej inställt pass hos en anställd med timlön", async () => {
    const w = await world();
    const ok1 = await w.shift(w.gun.employee.id, "2026-10-05");
    await w.shift(w.gun.employee.id, "2026-10-06");
    await w.shift(w.gun.employee.id, "2026-10-07", { publicationStatus: "DRAFT" }); // ej publicerat
    const cancelled = await w.shift(w.gun.employee.id, "2026-10-08");
    await db.shift.update({ where: { id: cancelled.id }, data: { cancelledAt: NOW, workStatus: "CANCELLED" } });
    await w.shift(w.gun.employee.id, "2026-12-01"); // inte slut än
    await w.shift(w.fast.employee.id, "2026-10-05"); // fast lön: ingår inte
    await w.shift(w.gun.employee.id, "2026-10-09", { category: "BOLLPLOCKARE" }); // fel kategori

    const r = await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-12-31" }, NOW);
    expect(r).toEqual({ created: 2, skippedLocked: 0 });
    const entries = await db.workTimeEntry.findMany({ orderBy: { workDate: "asc" } });
    expect(entries.map((e) => [e.source, e.status, e.registeredMinutes, e.approvedMinutes, e.category])).toEqual([
      ["SCHEDULE", "PRELIMINARY", 240, null, "GOLFSHOP"],
      ["SCHEDULE", "PRELIMINARY", 240, null, "GOLFSHOP"],
    ]);
    expect(entries[0].shiftId).toBe(ok1.id);
    // idempotent
    expect(await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-12-31" }, NOW)).toEqual({ created: 0, skippedLocked: 0 });
    expect(await db.workTimeEntry.count()).toBe(2);
  });

  it("registreringarna syns i rapporten, och bara admin (eller systemet) får skapa dem", async () => {
    const w = await world();
    await w.shift(w.gun.employee.id, "2026-10-05");
    await expect(registerScheduledTime(db, w.member, { from: "2026-10-01", to: "2026-10-31" }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(registerScheduledTime(db, w.admin, { from: "2026-10-31", to: "2026-10-01" }, NOW)).rejects.toBeInstanceOf(ValidationError);
    await registerScheduledTime(db, null, { from: "2026-10-01", to: "2026-10-31" }, NOW); // systemet
    const rows = await listWorkEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ employeeName: "Gun Golf", category: "GOLFSHOP", registeredMinutes: 240, status: "PRELIMINARY", pauseCount: 0, needsReview: false });
  });
});

describe("approveAllCleanEntries", () => {
  it("godkänner alla avslutade preliminära registreringar i intervallet", async () => {
    const w = await world();
    await w.shift(w.gun.employee.id, "2026-10-05");
    await w.shift(w.gun.employee.id, "2026-10-06");
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    const r = await approveAllCleanEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    expect(r).toEqual({ approved: 2, leftForReview: 0 });
    expect((await db.workTimeEntry.findMany()).every((e) => e.status === "APPROVED" && e.approvedMinutes === 240 && e.approvedById === w.admin.id)).toBe(true);
    expect(await approveAllCleanEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW)).toEqual({ approved: 0, leftForReview: 0 });
    await expect(approveAllCleanEntries(db, w.member, { from: "2026-10-01", to: "2026-10-31" }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("månadslåsning", () => {
  async function approvedOctober(w: Awaited<ReturnType<typeof world>>) {
    await w.shift(w.gun.employee.id, "2026-10-05");
    await w.shift(w.gun.employee.id, "2026-10-06");
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await approveAllCleanEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
  }

  it("låser en godkänd månad: fryser underlaget med timlön och belopp, och stoppar alla ändringar", async () => {
    const w = await world();
    await approvedOctober(w);
    expect(await getPayrollMonth(db, 2026, 10)).toMatchObject({ status: "OPEN" });
    const r = await lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW);
    expect(r).toEqual({ lines: 2, totalApprovedMinutes: 480, totalCompensationOre: 120_000 }); // 2 × 4 h × 150 kr = 1 200 kr
    const month = await getPayrollMonth(db, 2026, 10);
    expect(month).toMatchObject({ status: "LOCKED", totalApprovedMinutes: 480, totalCompensationOre: 120_000, lockedBy: "Adam" });
    const lines = await db.payrollReportLine.findMany({ orderBy: { workDate: "asc" } });
    expect(lines.map((l) => [l.employeeName, l.approvedMinutes, l.hourlyRateOre, l.compensationOre])).toEqual([["Gun Golf", 240, 15_000, 60_000], ["Gun Golf", 240, 15_000, 60_000]]);

    // En ändrad timlön efteråt ändrar aldrig det frysta underlaget.
    await db.payRate.updateMany({ where: { employeeId: w.gun.employee.id }, data: { hourlyRateOre: 20_000 } });
    expect((await db.payrollReportLine.findMany()).every((l) => l.hourlyRateOre === 15_000)).toBe(true);

    // Låst månad: inget kan godkännas, korrigeras eller skapas, och den kan inte låsas igen.
    const entry = await db.workTimeEntry.findFirstOrThrow();
    await expect(correctWorkEntry(db, w.admin, entry.id, { expectedVersion: entry.version, reason: "Fel sluttid", endedAt: new Date("2026-10-05T12:30:00Z"), now: NOW })).rejects.toBeInstanceOf(ConflictError);
    await w.shift(w.gun.employee.id, "2026-10-12");
    expect(await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW)).toEqual({ created: 0, skippedLocked: 1 });
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)).rejects.toBeInstanceOf(ConflictError);
  });

  it("vägrar låsa tidigt, med ogodkänt, pågående eller saknad timlön, och bara admin får", async () => {
    const w = await world();
    await w.shift(w.gun.employee.id, "2026-10-05");
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 11 }, NOW)).rejects.toThrow(/inte slut/); // pågående månad
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)).rejects.toThrow(/1 ej godkänd/);
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 13 }, NOW)).rejects.toBeInstanceOf(ValidationError);
    await expect(lockPayrollMonth(db, w.member, { year: 2026, month: 10 }, NOW)).rejects.toBeInstanceOf(ForbiddenError);

    // pågående registrering
    const open = await db.workTimeEntry.findFirstOrThrow();
    await db.workTimeEntry.update({ where: { id: open.id }, data: { registeredEndsAt: null } });
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)).rejects.toThrow(/1 pågående/);
    await db.workTimeEntry.update({ where: { id: open.id }, data: { registeredEndsAt: open.scheduledEndsAt } });

    // godkänd tid för någon som har timlön i systemet men saknar timlön den dagen
    await w.shift(w.per.employee.id, "2026-10-06");
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await approveAllCleanEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)).rejects.toThrow(/timlön saknas för Per Pass/);
    expect(await getPayrollMonth(db, 2026, 10)).toMatchObject({ status: "OPEN" }); // inget halvfärdigt sparades
    expect(await db.payrollReportLine.count()).toBe(0);
  });

  it("ursprunglig person visas på raden när passet bytts, och öppna igen kräver anledning, raderar bara underlaget och loggas", async () => {
    const w = await world();
    const s = await w.shift(w.per.employee.id, "2026-10-05"); // Per var ursprunglig person
    await db.shift.update({ where: { id: s.id }, data: { assignedEmployeeId: w.gun.employee.id } }); // passet byttes till Gun
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await approveAllCleanEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW);
    expect((await db.payrollReportLine.findFirstOrThrow()).originalEmployeeName).toBe("Per Pass");

    await expect(reopenPayrollMonth(db, w.admin, { year: 2026, month: 10, reason: "x" })).rejects.toThrow(/anledning/);
    await expect(reopenPayrollMonth(db, w.member, { year: 2026, month: 10, reason: "Fel timlön upptäckt" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(reopenPayrollMonth(db, w.admin, { year: 2026, month: 9, reason: "Fel timlön upptäckt" })).rejects.toThrow(/inte låst/);
    await reopenPayrollMonth(db, w.admin, { year: 2026, month: 10, reason: "Fel timlön upptäckt" });
    expect(await getPayrollMonth(db, 2026, 10)).toMatchObject({ status: "OPEN" });
    expect(await db.payrollReportLine.count()).toBe(0);
    expect(await db.workTimeEntry.count()).toBe(1); // registreringarna finns kvar
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "PAYROLL_MONTH_REOPENED" } });
    expect(log.metadata).toMatchObject({ year: 2026, month: 10, reason: "Fel timlön upptäckt" });

    // efter öppning går det att ändra igen, och månaden kan låsas på nytt
    const entry = await db.workTimeEntry.findFirstOrThrow();
    await correctWorkEntry(db, w.admin, entry.id, { expectedVersion: entry.version, reason: "Gick hem tidigare", endedAt: new Date("2026-10-05T11:00:00Z"), now: NOW });
    expect((await lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)).totalApprovedMinutes).toBe(120);
  });
});

describe("låst månad stoppar även schemaändringar", () => {
  it("nya, ändrade, inställda och återställda pass i en låst månad avvisas med tydligt besked, andra månader påverkas inte", async () => {
    const w = await world();
    const sh = await w.shift(w.gun.employee.id, "2026-10-05");
    const fixed = await w.shift(w.fast.employee.id, "2026-10-06"); // fast lön: ingen registrering, men passet är ändå i den låsta månaden
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await approveAllCleanEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW);

    const locked = { ok: false, issues: [{ code: "MONTH_LOCKED" }] };
    expect(await createShift(db, w.admin, { employeeId: w.gun.employee.id, date: "2026-10-20", from: "11:00", to: "15:00", now: NOW })).toMatchObject(locked);
    expect(await updateShift(db, w.admin, fixed.id, { employeeId: w.fast.employee.id, date: "2026-10-06", from: "11:00", to: "16:00", expectedVersion: fixed.version, confirmWarnings: true, now: NOW })).toMatchObject(locked);
    expect(await cancelShift(db, w.admin, fixed.id, { expectedVersion: fixed.version, confirmWarnings: true, now: NOW })).toMatchObject(locked);
    expect(await restoreShift(db, w.admin, sh.id, { expectedVersion: sh.version, confirmWarnings: true, now: NOW })).toMatchObject(locked);
    // att flytta ett pass UT ur en låst månad är också en ändring av den månaden
    expect(await updateShift(db, w.admin, fixed.id, { employeeId: w.fast.employee.id, date: "2026-11-10", from: "11:00", to: "15:00", expectedVersion: fixed.version, confirmWarnings: true, now: NOW })).toMatchObject(locked);
    // november är öppen
    expect(await createShift(db, w.admin, { employeeId: w.gun.employee.id, date: "2026-11-10", from: "11:00", to: "15:00", confirmWarnings: true, now: NOW })).toMatchObject({ ok: true });
    // öppnas månaden igen går det att ändra
    await reopenPayrollMonth(db, w.admin, { year: 2026, month: 10, reason: "Rättelse av pass" });
    expect(await createShift(db, w.admin, { employeeId: w.gun.employee.id, date: "2026-10-20", from: "11:00", to: "15:00", confirmWarnings: true, now: NOW })).toMatchObject({ ok: true });
  });
});

describe("låsningen hittar glömda Golfshop-pass och tål dubbelklick (QA tid-lon-export)", () => {
  it("ett pass som lagts in efter att tiden hämtats stoppar låsningen tills det är godkänt, i stället för att bli obetalt", async () => {
    const w = await world();
    await w.shift(w.gun.employee.id, "2026-10-05");
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await approveAllCleanEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await w.shift(w.gun.employee.id, "2026-10-28"); // glömt pass, inlagt i efterhand
    expect(await countUnregisteredShifts(db, 2026, 10, NOW)).toBe(1);
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)).rejects.toThrow(/1 ej godkänd registrering \(varav 1 Golfshop-pass som saknade registrering/);
    expect(await countUnregisteredShifts(db, 2026, 10, NOW)).toBe(0); // hämtat av låsningsförsöket
    expect(await getPayrollMonth(db, 2026, 10)).toMatchObject({ status: "OPEN" });
    await approveAllCleanEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    expect(await lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)).toMatchObject({ lines: 2, totalApprovedMinutes: 480 });
  });

  it("två låsningar samtidigt ger en låsning, ett 'redan låst' och en notis per person", async () => {
    const w = await world();
    await w.shift(w.gun.employee.id, "2026-10-05");
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await approveAllCleanEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    const res = await Promise.allSettled([lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW), lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(ConflictError);
    expect(await db.payrollReportLine.count()).toBe(1);
    expect(await db.notification.count({ where: { type: "PAYROLL_REPORT_READY", userId: w.gun.user!.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "PAYROLL_MONTH_LOCKED" } })).toBe(1);
  });

  it("ett godkännande som pågår samtidigt som låsningen hamnar antingen före (och följer med) eller stoppas", async () => {
    const w = await world();
    await w.shift(w.gun.employee.id, "2026-10-05");
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    const entry = await db.workTimeEntry.findFirstOrThrow();
    const [approve, lock] = await Promise.allSettled([approveWorkEntry(db, w.admin, entry.id, NOW), lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)]);
    const after = await db.workTimeEntry.findUniqueOrThrow({ where: { id: entry.id } });
    if (lock.status === "fulfilled") {
      // låsningen såg ett godkänt pass: då måste det finnas i det frysta underlaget
      expect(approve.status).toBe("fulfilled");
      expect(await db.payrollReportLine.count({ where: { workTimeEntryId: entry.id } })).toBe(1);
    } else {
      // låsningen hann före godkännandet och vägrade (ej godkänt), eller godkännandet stoppades av låst månad
      expect(await db.payrollReportLine.count()).toBe(0);
      expect(["APPROVED", "PRELIMINARY"]).toContain(after.status);
    }
  });
});
