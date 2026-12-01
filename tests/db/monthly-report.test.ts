import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { approveWorkEntry, correctWorkEntry, listWorkEntries } from "@/modules/bollplockare/server/reports";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { buildReportWorkbook, getPersonReport, listReportArchive, runMonthEndSweeps } from "@/server/services/monthly-report";
import { listMyNotifications } from "@/server/services/notifications";
import { addPayrollAdjustment, listPayrollAdjustments } from "@/server/services/payroll-adjustments";
import { lockPayrollMonth, registerScheduledTime } from "@/server/services/payroll";
import { createShift } from "@/server/services/shifts";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const BEFORE = new Date("2026-10-01T10:00:00Z");
const NOV = new Date("2026-11-03T10:00:00Z"); // månaden är slut
const OCT = { year: 2026, month: 10 };

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const eva = await makeEmployee(db, { firstName: "Eva", lastName: "Shop", category: "GOLFSHOP" });
  const dan = await makeEmployee(db, { firstName: "Dan", lastName: "Shop", category: "GOLFSHOP" });
  await db.payRate.create({ data: { employeeId: eva.employee.id, hourlyRateOre: 15_000, validFrom: dateStringToDbDate("2026-01-01"), validTo: dateStringToDbDate("2026-10-19"), createdById: admin.id } });
  await db.payRate.create({ data: { employeeId: eva.employee.id, hourlyRateOre: 16_000, validFrom: dateStringToDbDate("2026-10-20"), validTo: dateStringToDbDate("2026-10-31"), createdById: admin.id } });
  await db.payRate.create({ data: { employeeId: dan.employee.id, hourlyRateOre: 14_000, validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
  const shift = async (e: { employee: { id: string } }, date: string) => {
    const r = await createShift(db, admin, { employeeId: e.employee.id, date, from: "11:00", to: "15:00", publish: true, now: BEFORE });
    if (!r.ok) throw new Error("shift");
    return r.shiftId;
  };
  return { admin, adminUser, eva, dan, shift, eAct: { id: eva.user!.id, role: "GOLFSHOP" as const } };
}

async function approvedMonth() {
  const w = await world();
  await w.shift(w.eva, "2026-10-10"); // 150 kr/tim
  await w.shift(w.eva, "2026-10-24"); // 160 kr/tim efter lönehöjningen
  await w.shift(w.dan, "2026-10-11");
  await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOV);
  for (const e of await db.workTimeEntry.findMany()) await approveWorkEntry(db, w.admin, e.id, NOV);
  return w;
}

describe("individuell månadsrapport", () => {
  it("summerar antal pass, godkänd tid, rätt timlön per dag och ersättning före skatt", async () => {
    const w = await approvedMonth();
    const r = await getPersonReport(db, w.admin, { employeeId: w.eva.employee.id, ...OCT });
    expect(r.employee).toMatchObject({ name: "Eva Shop", category: "GOLFSHOP", hourlyPaid: true });
    expect(r.totals).toMatchObject({ sessions: 2, registeredMinutes: 480, approvedMinutes: 480, pendingMinutes: 0, compensationOre: 4 * 15_000 + 4 * 16_000, totalOre: 124_000, ratesOre: [15_000, 16_000], overtimeMinutes: 0, correctedSessions: 0 });
    expect(r.rows.map((x) => x.workDate)).toEqual(["2026-10-10", "2026-10-24"]);
    expect(r.locked).toBe(false);
  });

  it("en lönehöjning efteråt ändrar inte redan godkänd månad", async () => {
    const w = await approvedMonth();
    await db.payRate.create({ data: { employeeId: w.eva.employee.id, hourlyRateOre: 30_000, validFrom: dateStringToDbDate("2026-11-01"), createdById: w.adminUser.id } });
    const r = await getPersonReport(db, w.admin, { employeeId: w.eva.employee.id, ...OCT });
    expect(r.totals.compensationOre).toBe(124_000);
  });

  it("korrigeringar, extra tid och rast syns, och ogodkänd tid räknas inte som ersättning", async () => {
    const w = await world();
    const s = await w.shift(w.eva, "2026-10-10");
    await w.shift(w.eva, "2026-10-12");
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOV);
    const e = await db.workTimeEntry.findUniqueOrThrow({ where: { shiftId: s } });
    await correctWorkEntry(db, w.admin, e.id, { expectedVersion: e.version, reason: "Stannade 30 min", endedAt: new Date(e.registeredEndsAt!.getTime() + 30 * 60_000), now: NOV });
    const r = await getPersonReport(db, w.admin, { employeeId: w.eva.employee.id, ...OCT });
    expect(r.totals).toMatchObject({ sessions: 2, correctedSessions: 1, overtimeMinutes: 30, approvedMinutes: 270, pendingMinutes: 240, compensationOre: Math.round((270 / 60) * 15_000) });
  });

  it("justeringar efter låsning ingår i totalen, och bara för rätt person", async () => {
    const w = await approvedMonth();
    await lockPayrollMonth(db, w.admin, OCT, NOV);
    await addPayrollAdjustment(db, w.admin, { ...OCT, employeeId: w.eva.employee.id, minutesDelta: 30, date: "2026-10-24", reason: "Stängde sent" }, NOV);
    const eva = await getPersonReport(db, w.admin, { employeeId: w.eva.employee.id, ...OCT });
    const dan = await getPersonReport(db, w.admin, { employeeId: w.dan.employee.id, ...OCT });
    expect(eva.locked).toBe(true);
    expect([eva.totals.adjustmentMinutes, eva.totals.adjustmentOre, eva.totals.totalOre]).toEqual([30, 8_000, 124_000 + 8_000]);
    expect([dan.adjustments.length, dan.totals.adjustmentOre]).toEqual([0, 0]);
  });

  it("bara Admin, och en okänd person ger ett svar, inte ett krasch", async () => {
    const w = await approvedMonth();
    await expect(getPersonReport(db, w.eAct, { employeeId: w.eva.employee.id, ...OCT })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getPersonReport(db, w.admin, { employeeId: "finns-inte", ...OCT })).rejects.toBeInstanceOf(NotFoundError);
    const empty = await getPersonReport(db, w.admin, { employeeId: w.eva.employee.id, year: 2026, month: 9 });
    expect([empty.totals.sessions, empty.totals.totalOre]).toEqual([0, 0]);
  });
});

describe("arkiv och export", () => {
  it("arkivet listar bara låsta månader, senaste först, med summor", async () => {
    const w = await approvedMonth();
    expect(await listReportArchive(db, w.admin)).toEqual([]);
    await lockPayrollMonth(db, w.admin, OCT, NOV);
    const a = await listReportArchive(db, w.admin);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ year: 2026, month: 10, approvedMinutes: 720, compensationOre: 124_000 + 4 * 14_000, adjustments: 0 });
    await expect(listReportArchive(db, w.eAct)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("Excel-filen är ett giltigt arkiv med ett blad för pass och ett för summa per person", async () => {
    const w = await approvedMonth();
    const rows = await listWorkEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" });
    const bytes = buildReportWorkbook(rows, await listPayrollAdjustments(db, w.admin, OCT.year, OCT.month));
    const text = Buffer.from(bytes).toString("utf8");
    expect(Array.from(bytes.slice(0, 2))).toEqual([0x50, 0x4b]);
    expect(text).toContain("Summa per person");
    expect(text).toContain("Eva Shop");
    expect(text).toContain("Obetald rast (min)");
  });
});

describe("månadsskiftet", () => {
  it("Admin får en notis en gång om att föregående månads rapport är klar, och tiden hämtas från schemat", async () => {
    const w = await world();
    await w.shift(w.eva, "2026-10-10");
    await w.shift(w.dan, "2026-10-11");
    const adminNotes = async () => (await listMyNotifications(db, w.adminUser.id)).filter((n) => n.type === "PAYROLL_REPORT_READY");
    expect((await runMonthEndSweeps(db, new Date("2026-10-31T10:00:00Z"))).notified).toBe(0); // fortfarande oktober
    expect((await runMonthEndSweeps(db, NOV)).notified).toBe(1);
    expect(await db.workTimeEntry.count()).toBe(2);
    expect((await adminNotes())[0]).toMatchObject({ title: expect.stringContaining("oktober 2026"), linkPath: "/admin/rapporter?m=2026-10" });
    expect((await adminNotes())[0].body).toContain("2 registreringar");
    expect((await runMonthEndSweeps(db, new Date("2026-11-04T10:00:00Z"))).notified).toBe(0); // inte igen
    expect((await runMonthEndSweeps(db, new Date("2026-11-20T10:00:00Z"))).notified).toBe(0); // efter de första dagarna
  });

  it("ingen notis för en månad som redan är låst, och personalen får besked när månaden låses", async () => {
    const w = await approvedMonth();
    await lockPayrollMonth(db, w.admin, OCT, NOV);
    expect((await runMonthEndSweeps(db, NOV)).notified).toBe(0);
    const n = (await listMyNotifications(db, w.eva.user!.id)).find((x) => x.type === "PAYROLL_REPORT_READY");
    expect(n).toMatchObject({ title: "Din tid för oktober 2026 är klar", linkPath: "/golfshop/timmar?m=2026-10" });
    expect(n?.body).toContain("8 h 0 min");
    expect((await listMyNotifications(db, w.dan.user!.id)).some((x) => x.type === "PAYROLL_REPORT_READY")).toBe(true);
  });
});
