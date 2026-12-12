import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { weekPeriod } from "@/domain/report-period";
import { dateStringToDbDate } from "@/domain/time";
import { approveWorkEntry } from "@/modules/bollplockare/server/reports";
import { ForbiddenError } from "@/server/errors";
import { submitDailyClosing } from "@/server/services/daily-closing";
import { getEconomyOverview } from "@/server/services/economy";
import { registerScheduledTime } from "@/server/services/payroll";
import { createShift } from "@/server/services/shifts";
import { LocalFileStorage } from "@/server/storage/file-storage";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-27T19:00:00Z"); // fredag vecka 48
const jpeg = (n: number) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, n]);

beforeEach(async () => {
  await resetDb(db);
});

describe("ekonomiöversikt", () => {
  it("omsättning från dagsavslut och lönekostnad (godkänd + preliminär) per dag, med föregående vecka", async () => {
    const storage = new LocalFileStorage(mkdtempSync(join(tmpdir(), "golf-eco-")));
    const adminUser = await makeAdmin(db, "Adam");
    const admin = { id: adminUser.id, role: "ADMIN" as const };
    const eva = await makeEmployee(db, { firstName: "Eva", lastName: "Shop", category: "GOLFSHOP" });
    await db.payRate.create({ data: { employeeId: eva.employee.id, hourlyRateOre: 150_00, validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
    for (const date of ["2026-11-18", "2026-11-24", "2026-11-25"]) {
      const r = await createShift(db, admin, { employeeId: eva.employee.id, date, from: "10:00", to: "14:00", publish: true, now: new Date("2026-11-01T10:00:00Z") });
      if (!r.ok) throw new Error("shift");
    }
    await registerScheduledTime(db, admin, { from: "2026-11-01", to: "2026-11-26" }, NOW);
    const tuesday = await db.workTimeEntry.findFirstOrThrow({ where: { workDate: dateStringToDbDate("2026-11-24") } });
    await approveWorkEntry(db, admin, tuesday.id, NOW);
    const evaActor = { id: eva.user!.id, role: "GOLFSHOP" as const };
    await submitDailyClosing(db, storage, evaActor, { workDate: "2026-11-24", dayTotalOre: 8_000_00, bytes: jpeg(1), now: new Date("2026-11-24T18:00:00Z") });

    const o = await getEconomyOverview(db, admin, weekPeriod("2026-11-27"), NOW);
    expect(o.current).toMatchObject({ revenueOre: 8_000_00, approvedLaborOre: 600_00, preliminaryLaborOre: 600_00, closingDays: 1, missingClosings: 1 });
    expect(o.prev.laborOre).toBe(600_00); // onsdag 18/11, inte godkänd
    // Jämförelsen har lika många förflutna dagar (mån–fre) som den pågående veckan, som i Statistik.
    expect(o.previous).toMatchObject({ from: "2026-11-16", to: "2026-11-20" });
    expect(o.previousPartial).toBe(true);
    expect(o.basis).toBe("GROSS"); // momsen saknas på avslutet, så omsättningen är inklusive moms
    expect(o.trend).toHaveLength(12);
    expect(o.trend.at(-1)).toMatchObject({ key: "2026-11", revenueOre: 8_000_00, laborOre: 1_800_00 });
    expect(o.observations.some((x) => x.text.includes("saknar dagsavslut"))).toBe(true);

    await expect(getEconomyOverview(db, evaActor, weekPeriod("2026-11-27"), NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
