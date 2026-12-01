import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, getRangeDay, getSettings, updateSettings } from "@/modules/bollplockare/server/settings";
import { makeAdmin, resetDb, testDb } from "./helpers";

const db = testDb();

beforeEach(async () => {
  await resetDb(db);
});

describe("stängningstid för helg", () => {
  it("sparas, läses och styr rangens dag lördag/söndag men inte vardagar", async () => {
    const admin = await makeAdmin(db, "Adam");
    const actor = { id: admin.id, role: "ADMIN" as const };
    expect((await getSettings(db)).weekendCloseTime).toBeNull();
    await updateSettings(db, actor, { ...DEFAULT_SETTINGS, weekendCloseTime: "19:00" });
    expect((await getSettings(db)).weekendCloseTime).toBe("19:00");
    expect((await getRangeDay(db, "2026-11-28")).closeTime).toBe("19:00"); // lördag
    expect((await getRangeDay(db, "2026-11-27")).closeTime).toBe("20:00"); // fredag
  });

  it("tomt fält betyder samma tid alla dagar, och ogiltiga tider avvisas (även av databasen)", async () => {
    const admin = await makeAdmin(db, "Adam");
    const actor = { id: admin.id, role: "ADMIN" as const };
    await updateSettings(db, actor, { ...DEFAULT_SETTINGS, weekendCloseTime: "19:00" });
    await updateSettings(db, actor, { ...DEFAULT_SETTINGS, weekendCloseTime: "" });
    expect((await getSettings(db)).weekendCloseTime).toBeNull();
    await expect(updateSettings(db, actor, { ...DEFAULT_SETTINGS, weekendCloseTime: "25:00" })).rejects.toThrow();
    await expect(db.$executeRawUnsafe(`UPDATE "BollplockareSettings" SET "weekendCloseTime" = 'abc'`)).rejects.toThrow();
  });
});
