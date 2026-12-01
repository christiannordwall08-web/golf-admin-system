import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { approveWorkEntry } from "@/modules/bollplockare/server/reports";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { setPayrollEmployeeNumber } from "@/server/services/employee-admin";
import { lockPayrollMonth, registerScheduledTime } from "@/server/services/payroll";
import { exportLockedMonthPaxml } from "@/server/services/payroll-export";
import { createShift } from "@/server/services/shifts";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const BEFORE = new Date("2026-10-01T10:00:00Z");
const NOV = new Date("2026-11-03T10:00:00Z");
const OCT = { year: 2026, month: 10 };

beforeEach(async () => {
  await resetDb(db);
});

async function approvedMonth() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const eva = await makeEmployee(db, { firstName: "Eva", lastName: "Shop", category: "GOLFSHOP" });
  const dan = await makeEmployee(db, { firstName: "Dan", lastName: "Shop", category: "GOLFSHOP" });
  for (const e of [eva, dan]) await db.payRate.create({ data: { employeeId: e.employee.id, hourlyRateOre: 15_000, validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
  for (const [e, date] of [[eva, "2026-10-10"], [eva, "2026-10-24"], [dan, "2026-10-11"]] as const) {
    const r = await createShift(db, admin, { employeeId: e.employee.id, date, from: "11:00", to: "15:30", publish: true, now: BEFORE });
    if (!r.ok) throw new Error("shift");
  }
  await registerScheduledTime(db, admin, { from: "2026-10-01", to: "2026-10-31" }, NOV);
  for (const e of await db.workTimeEntry.findMany()) await approveWorkEntry(db, admin, e.id, NOV);
  return { admin, eva, dan, eAct: { id: eva.user!.id, role: "GOLFSHOP" as const } };
}

describe("PAXml-export av låst månad", () => {
  it("vägrar en öppen månad", async () => {
    const w = await approvedMonth();
    expect(await exportLockedMonthPaxml(db, w.admin, OCT)).toEqual({ ok: false, reason: "NOT_LOCKED" });
  });

  it("listar de som saknar anställningsnummer", async () => {
    const w = await approvedMonth();
    await lockPayrollMonth(db, w.admin, OCT, NOV);
    await setPayrollEmployeeNumber(db, w.admin, w.eva.employee.id, "7");
    expect(await exportLockedMonthPaxml(db, w.admin, OCT)).toEqual({ ok: false, reason: "MISSING_NUMBERS", names: ["Dan Shop"] });
  });

  it("skriver godkända timmar per person och dag, och loggar exporten", async () => {
    const w = await approvedMonth();
    await lockPayrollMonth(db, w.admin, OCT, NOV);
    await setPayrollEmployeeNumber(db, w.admin, w.eva.employee.id, "7");
    await setPayrollEmployeeNumber(db, w.admin, w.dan.employee.id, "12");
    const r = await exportLockedMonthPaxml(db, w.admin, { ...OCT, now: NOV });
    if (!r.ok) throw new Error(r.reason);
    expect(r).toMatchObject({ employees: 2, days: 3 });
    expect(r.xml).toContain("<format>LÖNIN</format>");
    expect(r.xml.indexOf('anstid="7"')).toBeLessThan(r.xml.indexOf('anstid="12"'));
    expect(r.xml).toContain("<datum>2026-10-24</datum>");
    expect(r.xml.match(/<timmar>4\.50<\/timmar>/g)).toHaveLength(3);
    expect(r.xml).not.toContain("Eva"); // bara nummer, inga namn i filen
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "PAYROLL_EXPORTED" } });
    expect(audit.metadata).toEqual({ format: "PAXML", employees: 2, days: 3 });
  });

  it("bara Admin får exportera eller ändra anställningsnummer", async () => {
    const w = await approvedMonth();
    await lockPayrollMonth(db, w.admin, OCT, NOV);
    await expect(exportLockedMonthPaxml(db, w.eAct, OCT)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setPayrollEmployeeNumber(db, w.eAct, w.eva.employee.id, "7")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("anställningsnumret valideras, kan tas bort och loggas utan själva numret", async () => {
    const w = await approvedMonth();
    await expect(setPayrollEmployeeNumber(db, w.admin, w.eva.employee.id, "7 OR 1")).rejects.toBeInstanceOf(ValidationError);
    await setPayrollEmployeeNumber(db, w.admin, w.eva.employee.id, " A-17 ");
    expect((await db.employee.findUniqueOrThrow({ where: { id: w.eva.employee.id } })).payrollEmployeeNumber).toBe("A-17");
    await setPayrollEmployeeNumber(db, w.admin, w.eva.employee.id, "");
    expect((await db.employee.findUniqueOrThrow({ where: { id: w.eva.employee.id } })).payrollEmployeeNumber).toBeNull();
    const logs = await db.auditLog.findMany({ where: { action: "EMPLOYEE_UPDATED", entityId: w.eva.employee.id } });
    expect(JSON.stringify(logs)).not.toContain("A-17");
  });
});
