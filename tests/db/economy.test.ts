import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { monthPeriod, weekPeriod } from "@/domain/report-period";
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
// En riktig, liten JPEG (2×1 px). n ändrar JFIF-upplösningen: samma bild, annan kontrollsumma (överlever rensningen av metadata).
const JPEG_BASE = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAABAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDAooorgPrT/9k=", "base64");
const jpeg = (n: number) => {
  const b = new Uint8Array(JPEG_BASE);
  b[15] = n;
  return b;
};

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
    expect(o.trend).toHaveLength(12);
    expect(o.trend.at(-1)).toMatchObject({ key: "2026-11", revenueOre: 8_000_00, laborOre: 1_800_00 });
    expect(o.observations.some((x) => x.text.includes("saknar dagsavslut"))).toBe(true);

    await expect(getEconomyOverview(db, evaActor, weekPeriod("2026-11-27"), NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("pågående månad: planerad lönekostnad från schemat som prognos, och jämförelse med samma antal dagar månaden före", async () => {
    const storage = new LocalFileStorage(mkdtempSync(join(tmpdir(), "golf-eco-")));
    const adminUser = await makeAdmin(db, "Adam");
    const admin = { id: adminUser.id, role: "ADMIN" as const };
    const eva = await makeEmployee(db, { firstName: "Eva", lastName: "Shop", category: "GOLFSHOP" });
    await db.payRate.create({ data: { employeeId: eva.employee.id, hourlyRateOre: 150_00, validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
    for (const date of ["2026-11-03", "2026-12-03", "2026-12-20"]) {
      const r = await createShift(db, admin, { employeeId: eva.employee.id, date, from: "10:00", to: "14:00", publish: true, now: new Date("2026-10-20T10:00:00Z") });
      if (!r.ok) throw new Error("shift");
    }
    await registerScheduledTime(db, admin, { from: "2026-11-01", to: "2026-11-30" }, new Date("2026-11-30T20:00:00Z")); // bara november registreras
    const evaActor = { id: eva.user!.id, role: "GOLFSHOP" as const };
    await submitDailyClosing(db, storage, evaActor, { workDate: "2026-11-03", dayTotalOre: 10_000_00, bytes: jpeg(1), now: new Date("2026-11-03T18:00:00Z") });
    await submitDailyClosing(db, storage, evaActor, { workDate: "2026-11-20", dayTotalOre: 50_000_00, bytes: jpeg(2), now: new Date("2026-11-20T18:00:00Z") });
    await submitDailyClosing(db, storage, evaActor, { workDate: "2026-12-03", dayTotalOre: 10_000_00, bytes: jpeg(3), now: new Date("2026-12-03T18:00:00Z") });

    const o = await getEconomyOverview(db, admin, monthPeriod({ year: 2026, month: 12 }), new Date("2026-12-08T12:00:00Z"));
    // Tiden för december är inte registrerad: lönekostnaden är 0, men prognosen enligt schemat är 2 pass × 4 h × 150 kr.
    expect(o.current).toMatchObject({ laborOre: 0, plannedLaborOre: 1_200_00, revenueOre: 10_000_00 });
    expect(o.prev.revenueOre).toBe(60_000_00); // hela november
    expect(o.comparison).toMatchObject({ partial: true, days: 7 });
    expect(o.comparison!.previous).toMatchObject({ revenueOre: 10_000_00, laborOre: 600_00, plannedLaborOre: 0 }); // 1–7 nov
    expect(o.comparison!.current).toMatchObject({ revenueOre: 10_000_00, plannedLaborOre: 600_00 }); // 1–7 dec
    expect(o.observations[0]).toMatchObject({ tone: "info" });
    expect(o.observations[0].text).toContain("ungefär som samma 7 dagar månaden före");
    expect(o.observations.some((x) => x.text.includes("prognos"))).toBe(true);
    expect(o.trend.at(-1)).toMatchObject({ key: "2026-12", laborOre: 0, plannedLaborOre: 1_200_00 });
  });
});
