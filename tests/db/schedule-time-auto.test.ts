import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { maybeRegisterScheduledTime } from "@/server/services/payroll";
import { createShift } from "@/server/services/shifts";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();

beforeEach(async () => {
  await resetDb(db);
});

describe("golfshopens tid läggs in automatiskt när passet är slut", () => {
  it("skapar en registrering när passet är slut, inte före, och högst en gång per minut", async () => {
    const adminUser = await makeAdmin(db, "Adam");
    const admin = { id: adminUser.id, role: "ADMIN" as const };
    const eva = await makeEmployee(db, { firstName: "Eva", lastName: "Shop", category: "GOLFSHOP" });
    await db.payRate.create({ data: { employeeId: eva.employee.id, hourlyRateOre: 150_00, validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
    const shift = async (date: string, from: string, to: string) => {
      const r = await createShift(db, admin, { employeeId: eva.employee.id, date, from, to, publish: true, now: new Date("2026-11-01T10:00:00Z") });
      if (!r.ok) throw new Error("shift");
    };
    await shift("2026-11-24", "10:00", "14:00"); // slutar 14:00 (13:00 UTC)
    await shift("2026-11-24", "15:00", "19:00"); // slutar 19:00 (18:00 UTC)

    // Passet pågår fortfarande: ingen registrering.
    const during = new Date("2026-11-24T12:00:00Z");
    await maybeRegisterScheduledTime(db, during);
    expect(await db.workTimeEntry.count()).toBe(0);

    // Efter första passet (och mer än en minut senare): det första passet registreras av sig självt.
    const after1 = new Date("2026-11-24T14:00:00Z");
    await maybeRegisterScheduledTime(db, after1);
    expect(await db.workTimeEntry.count()).toBe(1);
    expect(await db.workTimeEntry.findFirstOrThrow()).toMatchObject({ source: "SCHEDULE", status: "PRELIMINARY", category: "GOLFSHOP", employeeId: eva.employee.id });

    // Högst en gång per minut: 30 sekunder senare hoppas körningen över, efter en minut körs den igen. Inget blir dubbelt.
    await maybeRegisterScheduledTime(db, new Date(after1.getTime() + 30_000));
    expect(await db.workTimeEntry.count()).toBe(1);
    await maybeRegisterScheduledTime(db, new Date("2026-11-24T18:30:00Z"));
    expect(await db.workTimeEntry.count()).toBe(2);
    await maybeRegisterScheduledTime(db, new Date("2026-11-24T19:30:00Z"));
    expect(await db.workTimeEntry.count()).toBe(2);
  });
});
