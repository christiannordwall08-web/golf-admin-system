import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { approveWorkEntry, listWorkEntries } from "@/modules/bollplockare/server/reports";
import { ValidationError } from "@/server/errors";
import { setPayType } from "@/server/services/employee-admin";
import { lockPayrollMonth, registerScheduledTime } from "@/server/services/payroll";
import { changeHourlyRate } from "@/server/services/pay-rates";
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
  await db.payRate.create({ data: { employeeId: gun.employee.id, hourlyRateOre: 15_000, validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
  await makeShift(db, { employeeId: gun.employee.id, createdById: admin.id, date: "2026-10-05", from: "11:00", to: "15:00", publicationStatus: "PUBLISHED" });
  await registerScheduledTime(db, admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
  const entry = await db.workTimeEntry.findFirstOrThrow();
  return { admin, gun, entry };
}

describe("lön i efterhand", () => {
  it("godkänd tid behåller timlönen från godkännandet när en ny timlön läggs in bakåt i tiden", async () => {
    const w = await world();
    await approveWorkEntry(db, w.admin, w.entry.id, NOW);
    await changeHourlyRate(db, w.admin, { employeeId: w.gun.employee.id, hourlyRateOre: 20_000, effectiveFrom: "2026-10-01" });
    const [row] = await listWorkEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31", status: "ALL" });
    expect(row.hourlyRateOre).toBe(15_000); // 4 h × 150 kr, inte 200 kr
    expect(row.compensationOre).toBe(60_000);
  });

  it("tid som inte är godkänd än räknas med den nya timlönen", async () => {
    const w = await world();
    await changeHourlyRate(db, w.admin, { employeeId: w.gun.employee.id, hourlyRateOre: 20_000, effectiveFrom: "2026-10-01" });
    const [row] = await listWorkEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31", status: "ALL" });
    expect(row.hourlyRateOre).toBe(20_000);
  });

  it("en låst månad med godkänd tid kan inte få ändrad timlön eller lönetyp i efterhand", async () => {
    const w = await world();
    await approveWorkEntry(db, w.admin, w.entry.id, NOW);
    await lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW);
    await expect(changeHourlyRate(db, w.admin, { employeeId: w.gun.employee.id, hourlyRateOre: 20_000, effectiveFrom: "2026-10-01" })).rejects.toThrow(/låst/);
    await expect(changeHourlyRate(db, w.admin, { employeeId: w.gun.employee.id, hourlyRateOre: 20_000, effectiveFrom: "2026-09-01" })).rejects.toBeInstanceOf(ValidationError);
    await expect(setPayType(db, w.admin, w.gun.employee.id, "FIXED")).rejects.toThrow(/låst/);
    // Från månaden efter är det fritt.
    await expect(changeHourlyRate(db, w.admin, { employeeId: w.gun.employee.id, hourlyRateOre: 20_000, effectiveFrom: "2026-11-01" })).resolves.toBeTruthy();
  });
});
