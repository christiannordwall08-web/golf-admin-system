import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { copyShifts, weekAlignedOffset } from "@/server/services/schedule-copy";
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
  const shift = (employeeId: string, date: string, from = "11:00", to = "15:00", over: Partial<Parameters<typeof makeShift>[1]> = {}) =>
    makeShift(db, { employeeId, createdById: admin.id, date, from, to, ...over });
  return { admin, gun, per, shift, member: { id: gun.user!.id, role: "GOLFSHOP" as const } };
}

const dayList = async () =>
  (await db.shift.findMany({ orderBy: [{ localDate: "asc" }, { startsAt: "asc" }], include: { assignedEmployee: true } })).map(
    (s) => `${s.localDate.toISOString().slice(0, 10)} ${s.assignedEmployee.firstName} ${s.publicationStatus}`,
  );

describe("copyShifts", () => {
  it("kopierar en vecka framåt som utkast med samma personer och tider, och lämnar källan orörd", async () => {
    const w = await world();
    await w.shift(w.gun.employee.id, "2026-12-07", "11:00", "15:00", { publicationStatus: "PUBLISHED" });
    await w.shift(w.per.employee.id, "2026-12-09", "12:00", "16:30");
    await w.shift(w.gun.employee.id, "2026-12-13", "10:00", "14:00");
    const r = await copyShifts(db, w.admin, { category: "GOLFSHOP", from: "2026-12-07", to: "2026-12-13", targetStart: "2026-12-14" }, NOW);
    expect(r).toEqual({ created: 3, skipped: [] });
    expect(await dayList()).toEqual([
      "2026-12-07 Gun PUBLISHED", "2026-12-09 Per DRAFT", "2026-12-13 Gun DRAFT",
      "2026-12-14 Gun DRAFT", "2026-12-16 Per DRAFT", "2026-12-20 Gun DRAFT", // kopiorna är utkast, även om källan var publicerad
    ]);
    const copied = await db.shift.findFirstOrThrow({ where: { localDate: dateStringToDbDate("2026-12-16") } });
    expect([copied.startsAt.toISOString(), copied.endsAt.toISOString()]).toEqual(["2026-12-16T11:00:00.000Z", "2026-12-16T15:30:00.000Z"]); // 12.00–16.30 svensk vintertid
  });

  it("flyttar alltid hela veckor så att veckodagen behålls, även när valt startdatum ligger på en annan veckodag", async () => {
    const w = await world();
    await w.shift(w.gun.employee.id, "2026-12-07", "11:00", "15:00"); // måndag
    await w.shift(w.gun.employee.id, "2026-12-09", "11:00", "15:00"); // onsdag
    // Start valt på en torsdag (17 dec): närmaste hela vecka framåt är 14 dec.
    const r = await copyShifts(db, w.admin, { category: "GOLFSHOP", from: "2026-12-07", to: "2026-12-13", targetStart: "2026-12-17" }, NOW);
    expect(r.created).toBe(2);
    const copies = await db.shift.findMany({ where: { localDate: { gte: dateStringToDbDate("2026-12-14") } }, orderBy: { localDate: "asc" } });
    expect(copies.map((c) => c.localDate.toISOString().slice(0, 10))).toEqual(["2026-12-14", "2026-12-16"]);
    expect(weekAlignedOffset("2026-11-01", "2026-11-30", "2026-12-01")).toBe(35); // en månad framåt: hela veckor, ingen överlappning
    expect(weekAlignedOffset("2026-12-14", "2026-12-14", "2026-11-01")).toBe(-42);
  });

  it("kan publicera direkt, och hoppar över inställda pass och personer som slutat", async () => {
    const w = await world();
    await w.shift(w.gun.employee.id, "2026-12-07");
    const cancelled = await w.shift(w.gun.employee.id, "2026-12-08");
    await db.shift.update({ where: { id: cancelled.id }, data: { cancelledAt: NOW, workStatus: "CANCELLED" } });
    await w.shift(w.per.employee.id, "2026-12-09");
    await db.employee.update({ where: { id: w.per.employee.id }, data: { status: "INACTIVE" } });
    const r = await copyShifts(db, w.admin, { category: "GOLFSHOP", from: "2026-12-07", to: "2026-12-13", targetStart: "2026-12-14", publish: true }, NOW);
    expect(r.created).toBe(1);
    expect((await db.shift.findFirstOrThrow({ where: { localDate: dateStringToDbDate("2026-12-14") } })).publicationStatus).toBe("PUBLISHED");
  });

  it("hoppar över det som inte går (dubbelbokning, datum som redan varit) med förklaring, och skapar resten", async () => {
    const w = await world();
    await w.shift(w.gun.employee.id, "2026-12-07");
    await w.shift(w.gun.employee.id, "2026-12-08");
    await w.shift(w.gun.employee.id, "2026-12-14", "13:00", "17:00"); // redan ett pass som krockar med kopian av 7:e
    const r = await copyShifts(db, w.admin, { category: "GOLFSHOP", from: "2026-12-07", to: "2026-12-13", targetStart: "2026-12-14" }, NOW);
    expect(r.created).toBe(1);
    expect(r.skipped).toHaveLength(1);
    expect(r.skipped[0]).toMatchObject({ who: "Gun Golf", date: "2026-12-14" });
    expect(r.skipped[0].reason).toMatch(/överlappande/);

    // bakåt i tiden: datum som redan varit kopieras inte
    const back = await copyShifts(db, w.admin, { category: "GOLFSHOP", from: "2026-12-14", to: "2026-12-14", targetStart: "2026-11-01" }, NOW);
    expect(back.created).toBe(0);
    expect(back.skipped[0].reason).toMatch(/tagit slut|förflutna/);
  });

  it("bollplockare: en stängd dag i målet hoppas över", async () => {
    const w = await world();
    const boll = await makeEmployee(db, { firstName: "Bo", lastName: "Boll", category: "BOLLPLOCKARE" });
    await w.shift(boll.employee.id, "2026-12-07", "11:00", "15:00", { category: "BOLLPLOCKARE" });
    await w.shift(boll.employee.id, "2026-12-08", "11:00", "15:00", { category: "BOLLPLOCKARE" });
    await db.bollplockareDayOverride.create({ data: { date: dateStringToDbDate("2026-12-15"), isClosed: true, createdById: w.admin.id } });
    const r = await copyShifts(db, w.admin, { category: "BOLLPLOCKARE", from: "2026-12-07", to: "2026-12-13", targetStart: "2026-12-14" }, NOW);
    expect(r.created).toBe(1);
    expect(r.skipped).toMatchObject([{ who: "Bo Boll", date: "2026-12-15" }]);
    expect(r.skipped[0].reason).toMatch(/stängd/i);
  });

  it("avvisar ogiltiga val och obehöriga", async () => {
    const w = await world();
    const base = { category: "GOLFSHOP" as const, from: "2026-12-07", to: "2026-12-13", targetStart: "2026-12-14" };
    await expect(copyShifts(db, w.admin, { ...base, targetStart: "2026-12-07" }, NOW)).rejects.toThrow(/samma period/);
    // Ett startdatum som skulle överlappa källan flyttas till nästa hela vecka i stället för att ge fel.
    await expect(copyShifts(db, w.admin, { ...base, targetStart: "2026-12-10" }, NOW)).resolves.toEqual({ created: 0, skipped: [] });
    await expect(copyShifts(db, w.admin, { ...base, to: "2026-12-01" }, NOW)).rejects.toThrow(/Slutdatum/);
    await expect(copyShifts(db, w.admin, { ...base, to: "2027-03-01", targetStart: "2027-04-01" }, NOW)).rejects.toThrow(/högst 62/);
    await expect(copyShifts(db, w.admin, { ...base, from: "7 december" }, NOW)).rejects.toBeInstanceOf(ValidationError);
    await expect(copyShifts(db, w.member, base, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.shift.count()).toBe(0);
  });
});
