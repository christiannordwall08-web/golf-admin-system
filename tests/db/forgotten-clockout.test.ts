import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate, localToInstant } from "@/domain/time";
import { type Pt, interiorPoint, offsetPoint } from "@/modules/bollplockare/domain/geo";
import { clockIn } from "@/modules/bollplockare/server/clock";
import { autoCloseForgottenEntries } from "@/modules/bollplockare/server/forgotten";
import { approveWorkEntry, correctWorkEntry, endOpenWorkEntry } from "@/modules/bollplockare/server/reports";
import { saveWorkArea } from "@/modules/bollplockare/server/settings";
import { runBollplockareSweeps } from "@/modules/bollplockare/server/sweeps";
import { ForbiddenError } from "@/server/errors";
import { listMyNotifications } from "@/server/services/notifications";
import { lockPayrollMonth } from "@/server/services/payroll";
import { createShift } from "@/server/services/shifts";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const SW: Pt = [59.0, 15.0];
const NW = offsetPoint(SW, 300, 0);
const NE = offsetPoint(NW, 400, 90);
const SE = offsetPoint(NE, 300, 180);
const RING = [SW, NW, NE, SE];
const inside = interiorPoint([RING]);
const pos = (p: Pt) => ({ kind: "position" as const, lat: p[0], lng: p[1], accuracyM: 8, fixAt: null });
const at = (date: string, time: string, sec = 0) => new Date(localToInstant(date, time).getTime() + sec * 1000);
const SETUP = new Date("2026-10-01T10:00:00Z");
const D1 = "2026-10-06"; // tisdag, rangen stänger 20.00
const D2 = "2026-10-07";

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const erik = await makeEmployee(db, { firstName: "Erik", lastName: "Boll", category: "BOLLPLOCKARE" });
  await saveWorkArea(db, admin, { polygons: [RING.map((p) => [...p])], marginMeters: 40, expectedVersion: 0 });
  for (const d of [D1, D2]) {
    const r = await createShift(db, admin, { employeeId: erik.employee.id, date: d, from: "00:00", to: "00:01", publish: true, now: SETUP });
    if (!r.ok) throw new Error("setup");
  }
  const act = { id: erik.user!.id, role: "BOLLPLOCKARE" as const };
  return { admin, adminUser, erik, act };
}

/** Erik checkar in 19.45 men checkar aldrig ut. */
async function forgetToClockOut() {
  const w = await world();
  expect(await clockIn(db, w.act, { sample: pos(inside), now: at(D1, "19:45") })).toMatchObject({ ok: true });
  return w;
}

describe("glömd utcheckning: stängs automatiskt vid längsta pass och hindrar aldrig nästa pass", () => {
  it("rör ingenting inom längsta pass (3 h), men stänger vid gränsen (inte senare) och flaggar för granskning", async () => {
    const w = await forgetToClockOut();
    expect(await autoCloseForgottenEntries(db, at(D1, "22:40"))).toBe(0);
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredEndsAt).toBeNull();

    expect(await autoCloseForgottenEntries(db, at(D2, "06:05"))).toBe(1);
    const e = await db.workTimeEntry.findFirstOrThrow({ include: { bollplockareSession: true } });
    expect(e.registeredEndsAt).toEqual(at(D1, "22:45")); // 19.45 + 180 min, inte 06.05 nästa morgon
    expect(e.registeredMinutes).toBe(180);
    expect(e.status).toBe("PRELIMINARY"); // inget godkänns automatiskt
    expect(e.bollplockareSession).toMatchObject({ needsReview: true, lastLat: null, lastLng: null });
    expect(e.bollplockareSession!.reviewReasons.some((r) => r.startsWith("Glömd utcheckning"))).toBe(true);
    expect((await db.shift.findFirstOrThrow({ where: { id: e.shiftId } })).workStatus).toBe("COMPLETED");

    expect((await listMyNotifications(db, w.erik.user!.id)).some((n) => n.title === "Ditt pass stängdes automatiskt")).toBe(true);
    expect((await listMyNotifications(db, w.adminUser.id)).some((n) => n.title.includes("stängdes automatiskt"))).toBe(true);
    expect(await db.auditLog.count({ where: { action: "BOLLPLOCKARE_AUTO_CLOCK_OUT" } })).toBe(1);
    expect(await autoCloseForgottenEntries(db, at(D2, "06:10"))).toBe(0); // inte två gånger
  });

  it("nästa dags incheckning fungerar direkt, utan att någon behövt köra något, och panelen visar inte det gamla passet som pågående", async () => {
    const w = await forgetToClockOut();
    // den gamla registreringen är öppen, men nästa dags incheckning avslutar den först (annars stoppar databasen ett andra öppet pass)
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredEndsAt).toBeNull();
    const r = await clockIn(db, w.act, { sample: pos(inside), now: at(D2, "19:45") });
    expect(r).toMatchObject({ ok: true });
    const entries = await db.workTimeEntry.findMany({ orderBy: { workDate: "asc" } });
    expect(entries.map((e) => [e.registeredEndsAt !== null, e.workDate.toISOString().slice(0, 10)])).toEqual([[true, D1], [false, D2]]);
  });

  it("de schemalagda kontrollerna avslutar också, och räknar det", async () => {
    await forgetToClockOut();
    const r = await runBollplockareSweeps(db, at(D2, "06:30"));
    expect(r.autoClosed).toBe(1);
  });

  it("det avslutade passet går att godkänna eller rätta av admin som vanligt", async () => {
    const w = await forgetToClockOut();
    await autoCloseForgottenEntries(db, at(D2, "06:05"));
    const e = await db.workTimeEntry.findFirstOrThrow();
    const fixed = await correctWorkEntry(db, w.admin, e.id, { expectedVersion: e.version, reason: "Bekräftat: gick hem 21.30", endedAt: at(D1, "21:30"), now: at(D2, "09:00") });
    expect(fixed.registeredMinutes).toBe(105);
    const row = await db.workTimeEntry.findFirstOrThrow();
    expect([row.status, row.approvedMinutes]).toEqual(["CORRECTED", 105]);
    expect(await approveWorkEntry(db, w.admin, e.id, at(D2, "09:30"))).toBeUndefined(); // redan godkänd: ingen ändring
  });
});

describe("admin avslutar ett öppet pass (endOpenWorkEntry)", () => {
  it("sätter sluttid, korrigerar och godkänner med anledning och historik, och personen notifieras", async () => {
    const w = await forgetToClockOut();
    const e = await db.workTimeEntry.findFirstOrThrow();
    const r = await endOpenWorkEntry(db, w.admin, e.id, { endedAt: at(D1, "21:20"), reason: "Personen ringde och sa sluttiden", now: at(D1, "23:30") });
    expect(r).toEqual({ registeredMinutes: 95, pausedMinutes: 0 });
    const after = await db.workTimeEntry.findFirstOrThrow({ include: { corrections: true, bollplockareSession: true } });
    expect([after.status, after.approvedMinutes, after.approvedById]).toEqual(["CORRECTED", 95, w.adminUser.id]);
    expect(after.corrections).toHaveLength(1);
    expect(after.corrections[0]).toMatchObject({ reason: "Personen ringde och sa sluttiden", previousApprovedMinutes: null, newApprovedMinutes: 95 });
    expect(after.bollplockareSession).toMatchObject({ needsReview: false, lastLat: null });
    expect((await listMyNotifications(db, w.erik.user!.id)).some((n) => n.type === "WORKTIME_CORRECTED")).toBe(true);
  });

  it("avvisar: redan avslutat, ingen anledning, framtid, före incheckning, obehörig och låst månad", async () => {
    const w = await forgetToClockOut();
    const e = await db.workTimeEntry.findFirstOrThrow();
    const ok = { endedAt: at(D1, "21:00"), reason: "Bekräftat", now: at(D1, "23:30") };
    await expect(endOpenWorkEntry(db, w.admin, e.id, { ...ok, reason: "x" })).rejects.toThrow(/anledning/);
    await expect(endOpenWorkEntry(db, w.admin, e.id, { ...ok, endedAt: at(D1, "19:00") })).rejects.toThrow(/efter incheckningen/);
    await expect(endOpenWorkEntry(db, w.admin, e.id, { ...ok, endedAt: at(D1, "23:59") })).rejects.toThrow(/framtiden/);
    await expect(endOpenWorkEntry(db, w.act, e.id, ok)).rejects.toBeInstanceOf(ForbiddenError);
    await endOpenWorkEntry(db, w.admin, e.id, ok);
    await expect(endOpenWorkEntry(db, w.admin, e.id, ok)).rejects.toThrow(/redan avslutat/);
    await expect(endOpenWorkEntry(db, w.admin, "finns-inte", ok)).rejects.toBeInstanceOf(Error);
  });

  it("ett öppet pass hindrar månadslåsningen tills admin avslutat det", async () => {
    const w = await forgetToClockOut();
    const e = await db.workTimeEntry.findFirstOrThrow();
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, at("2026-11-02", "09:00"))).rejects.toThrow(/1 pågående/);
    await endOpenWorkEntry(db, w.admin, e.id, { endedAt: at(D1, "21:00"), reason: "Bekräftat med personen", now: at(D2, "09:00") });
    await db.payRate.create({ data: { employeeId: w.erik.employee.id, hourlyRateOre: 13_500, validFrom: dateStringToDbDate("2026-01-01"), createdById: w.adminUser.id } });
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, at("2026-11-02", "09:00"))).resolves.toMatchObject({ lines: 1, totalApprovedMinutes: 75 });
  });
});
