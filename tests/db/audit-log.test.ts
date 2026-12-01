import { beforeEach, describe, expect, it } from "vitest";
import { auditActionLabel } from "@/domain/audit-labels";
import { writeAudit } from "@/server/audit";
import { ForbiddenError } from "@/server/errors";
import { AUDIT_PAGE_SIZE, listAuditLog } from "@/server/queries/audit";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();

beforeEach(async () => {
  await resetDb(db);
});

describe("listAuditLog", () => {
  it("bara admin får läsa, nyast först, med namn på vem som gjorde det och 'systemet' för automatiska händelser", async () => {
    const adminUser = await makeAdmin(db, "Adam");
    const staff = await makeEmployee(db, { firstName: "Gun", lastName: "Golf" });
    await writeAudit(db, { actorId: adminUser.id, action: "PAYRATE_CHANGED", entityType: "Employee", entityId: "e1", before: { hourlyRateOre: 14_000 }, after: { hourlyRateOre: 15_000 } });
    await writeAudit(db, { actorId: staff.user!.id, action: "SHIFT_APPROVED_BY_EMPLOYEE", entityType: "Shift", entityId: "s1" });
    await writeAudit(db, { actorId: null, action: "BOLLPLOCKARE_SWEEP", entityType: "System" });
    const admin = { id: adminUser.id, role: "ADMIN" as const };

    const { rows } = await listAuditLog(db, admin, {});
    expect(rows.map((r) => [r.actor, r.action])).toEqual([[null, "BOLLPLOCKARE_SWEEP"], ["Gun Golf", "SHIFT_APPROVED_BY_EMPLOYEE"], ["Adam", "PAYRATE_CHANGED"]]);
    expect(rows[2].details).toEqual({ before: { hourlyRateOre: 14_000 }, after: { hourlyRateOre: 15_000 } });
    expect(rows[0].details).toBeNull();
    await expect(listAuditLog(db, { id: staff.user!.id, role: "GOLFSHOP" }, {})).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("filtrerar på händelse och bläddrar sida för sida utan att tappa eller dubblera något", async () => {
    const adminUser = await makeAdmin(db, "Adam");
    const admin = { id: adminUser.id, role: "ADMIN" as const };
    const total = AUDIT_PAGE_SIZE + 7;
    for (let i = 0; i < total; i++) await writeAudit(db, { actorId: adminUser.id, action: i % 2 === 0 ? "SHIFT_CREATED" : "SHIFT_UPDATED", entityType: "Shift", entityId: `s${i}` });

    const first = await listAuditLog(db, admin, {});
    expect(first.rows).toHaveLength(AUDIT_PAGE_SIZE);
    expect(first.nextBefore).not.toBeNull();
    expect(first.actions).toEqual(["SHIFT_CREATED", "SHIFT_UPDATED"]);
    const second = await listAuditLog(db, admin, { before: first.nextBefore! });
    const ids = [...first.rows, ...second.rows].map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length); // inga dubbletter
    expect(second.nextBefore).toBeNull();

    const created = await listAuditLog(db, admin, { action: "SHIFT_CREATED" });
    expect(created.rows.every((r) => r.action === "SHIFT_CREATED")).toBe(true);
    expect(created.rows.length).toBe(Math.ceil(total / 2));
  });

  it("svenska namn på kända händelser, okända visas som de är", () => {
    expect(auditActionLabel("PAYROLL_MONTH_LOCKED")).toBe("Månad låst");
    expect(auditActionLabel("NY_HANDELSE")).toBe("NY_HANDELSE");
  });
});
