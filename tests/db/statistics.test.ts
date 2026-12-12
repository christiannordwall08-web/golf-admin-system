import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { submitDailyClosing } from "@/server/services/daily-closing";
import { registerScheduledTime } from "@/server/services/payroll";
import { createShift } from "@/server/services/shifts";
import { addOperatingCost, getStatistics, saveSeason, voidOperatingCost } from "@/server/services/statistics";
import { LocalFileStorage } from "@/server/storage/file-storage";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-27T19:00:00Z"); // fredag 27 nov, Stockholm 20:00
const jpeg = (n: number) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, n]);
const kr = (n: number) => n * 100;

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const storage = new LocalFileStorage(mkdtempSync(join(tmpdir(), "golf-stats-")));
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const eva = await makeEmployee(db, { firstName: "Eva", lastName: "Shop", category: "GOLFSHOP" });
  await db.payRate.create({ data: { employeeId: eva.employee.id, hourlyRateOre: kr(150), validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
  const evaActor = { id: eva.user!.id, role: "GOLFSHOP" as const };
  const shift = async (date: string) => {
    const r = await createShift(db, admin, { employeeId: eva.employee.id, date, from: "10:00", to: "14:00", publish: true, now: new Date("2026-11-01T10:00:00Z") });
    if (!r.ok) throw new Error("shift");
  };
  const closing = (date: string, over: Record<string, unknown> = {}, n = 1, now = new Date(`${date}T18:00:00Z`)) =>
    submitDailyClosing(db, storage, evaActor, { workDate: date, dayTotalOre: kr(10_000), shopSalesOre: kr(8_000), rangeSalesOre: kr(2_000), vatOre: kr(2_000), bytes: jpeg(n), now, ...over });
  return { admin, eva, evaActor, shift, closing, storage };
}

describe("statistik ur riktiga dagsavslut", () => {
  it("omsättning per verksamhetsdel, moms, saknade dagar och vinst när allt som krävs finns", async () => {
    const w = await world();
    await w.shift("2026-11-24");
    await w.shift("2026-11-26"); // torsdag: pass men inget avslut
    await w.closing("2026-11-24");
    await registerScheduledTime(db, w.admin, { from: "2026-11-01", to: "2026-11-26" }, NOW);

    const v1 = await getStatistics(db, w.admin, { p: "vecka" }, NOW);
    expect(v1.elapsedTo).toBe("2026-11-27");
    expect(v1.current).toMatchObject({ closingDays: 1, grossOre: kr(10_000), netOre: kr(8_000), shopGrossOre: kr(8_000), rangeGrossOre: kr(2_000), missingDays: ["2026-11-26"] });
    expect(v1.current.profit.state).toBe("unknown"); // kostnader och ett saknat avslut

    // Registrera kostnader för båda verksamhetsdelarna och lämna det saknade avslutet: vinsten är fortfarande okänd (saknat avslut).
    await addOperatingCost(db, w.admin, { month: "2026-11", category: "GOLFSHOP", kind: "PURCHASES", amountOre: kr(3_000), now: NOW });
    await addOperatingCost(db, w.admin, { month: "2026-11", category: "BOLLPLOCKARE", kind: "OTHER", amountOre: 0, now: NOW });
    expect((await getStatistics(db, w.admin, { p: "vecka" }, NOW)).current.profit.state).toBe("unknown");

    // Avslutet för torsdagen kommer in: nu finns allt, och statistiken uppdateras utan någon annan åtgärd.
    await w.closing("2026-11-26", {}, 2);
    const v2 = await getStatistics(db, w.admin, { p: "vecka" }, NOW);
    expect(v2.current.missingDays).toEqual([]);
    expect(v2.current).toMatchObject({ closingDays: 2, grossOre: kr(20_000), netOre: kr(16_000) });
    expect(v2.current.costOre).toBe(kr(500)); // 3 000 kr / 30 dagar × 5 dagar (23–27 nov)
    if (v2.current.profit.state !== "ok") throw new Error(JSON.stringify(v2.current.profit));
    expect(v2.current.profit.ore).toBe(kr(16_000) - v2.current.laborOre - kr(500));
    expect(v2.series.find((p) => p.date === "2026-11-24")).toMatchObject({ total: kr(8_000), shop: kr(6_400), range: kr(1_600) });
    expect(v2.dayRows.find((d) => d.date === "2026-11-26")).toMatchObject({ status: "OK", submissions: 1 });
  });

  it("ett korrigerat dagsavslut ersätter det förra: inget räknas två gånger", async () => {
    const w = await world();
    await w.shift("2026-11-24");
    await w.closing("2026-11-24", { dayTotalOre: kr(5_000), shopSalesOre: kr(4_000), rangeSalesOre: kr(1_000), vatOre: kr(1_000) }, 1, new Date("2026-11-24T12:00:00Z"));
    expect((await getStatistics(db, w.admin, { p: "vecka" }, NOW)).current.grossOre).toBe(kr(5_000));
    await w.closing("2026-11-24", {}, 2, new Date("2026-11-24T18:00:00Z")); // senare kvitto med hela dagen
    const v = await getStatistics(db, w.admin, { p: "vecka" }, NOW);
    expect(v.current).toMatchObject({ grossOre: kr(10_000), closingDays: 1 });
    expect(v.dayRows.find((d) => d.date === "2026-11-24")).toMatchObject({ submissions: 2, totalOre: kr(10_000) });
  });

  it("jämför med lika många dagar i förra veckan och markerar dagar utan uppdelning", async () => {
    const w = await world();
    await w.closing("2026-11-17"); // förra veckan, tisdag
    await w.closing("2026-11-24", { shopSalesOre: null, rangeSalesOre: null }, 2);
    const v = await getStatistics(db, w.admin, { p: "vecka" }, NOW);
    expect(v.comparison).toMatchObject({ from: "2026-11-16", to: "2026-11-20", label: "Föregående vecka" });
    expect(v.previous).toMatchObject({ grossOre: kr(10_000), closingDays: 1 });
    expect(v.current).toMatchObject({ grossOre: kr(10_000), splitComplete: false, shopGrossOre: 0 });
    expect(v.current.shop.profit.state).toBe("unknown");
  });

  it("ett eget intervall i framtiden ger ett begripligt fel och förvalet (förra månaden), aldrig ett serverfel", async () => {
    const w = await world();
    const v = await getStatistics(db, w.admin, { p: "eget", fran: "2026-12-10", till: "2026-12-12" }, NOW);
    expect(v.range.kind).toBe("eget");
    expect(v.range.problem).toMatch(/framtiden/);
    expect(v.range.from).toBe("2026-10-01");
    const orimligt = await getStatistics(db, w.admin, { p: "eget", fran: "0001-01-01", till: "9999-12-31" }, NOW);
    expect(orimligt.range.problem).toBeTruthy();
  });
});

describe("behörighet", () => {
  it("bara Admin ser statistiken och hanterar kostnader", async () => {
    const w = await world();
    const bollplockare = await makeEmployee(db, { firstName: "Ball", lastName: "Plock", category: "BOLLPLOCKARE" });
    for (const actor of [w.evaActor, { id: bollplockare.user!.id, role: "BOLLPLOCKARE" as const }]) {
      await expect(getStatistics(db, actor, {}, NOW)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(addOperatingCost(db, actor, { month: "2026-11", category: "GOLFSHOP", kind: "OTHER", amountOre: 1, now: NOW })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(saveSeason(db, actor, { startMonth: 4, startDay: 1, endMonth: 10, endDay: 31 })).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect((await getStatistics(db, w.admin, {}, NOW)).range.kind).toBe("manad");
  });
});

describe("kostnader och säsong", () => {
  it("validerar, loggar och stryker utan att radera", async () => {
    const w = await world();
    const bad = [
      { month: "2026-13", amountOre: 1 },
      { month: "2026-12", amountOre: 1 }, // framtida månad
      { month: "2026-11", amountOre: -1 },
      { month: "2026-11", amountOre: 1.5 },
    ];
    for (const b of bad) await expect(addOperatingCost(db, w.admin, { category: "GOLFSHOP", kind: "OTHER", now: NOW, ...b })).rejects.toBeInstanceOf(ValidationError);
    const { id } = await addOperatingCost(db, w.admin, { month: "2026-11", category: "GOLFSHOP", kind: "PURCHASES", amountOre: kr(1_000), note: " bollar ", now: NOW });
    expect(await db.auditLog.count({ where: { action: "OPERATING_COST_ADDED", entityId: id } })).toBe(1);
    expect((await getStatistics(db, w.admin, { p: "manad" }, NOW)).costs).toHaveLength(1);
    await voidOperatingCost(db, w.admin, id, NOW);
    expect((await getStatistics(db, w.admin, { p: "manad" }, NOW)).costs).toHaveLength(0);
    expect(await db.operatingCost.count()).toBe(1); // raden finns kvar, struken
    await expect(voidOperatingCost(db, w.admin, id, NOW)).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.auditLog.count({ where: { action: "OPERATING_COST_VOIDED" } })).toBe(1);
  });

  it("säsongens datum sparas, loggas och styr 'Denna säsong'", async () => {
    const w = await world();
    await expect(saveSeason(db, w.admin, { startMonth: 2, startDay: 31, endMonth: 10, endDay: 31 })).rejects.toBeInstanceOf(ValidationError);
    await saveSeason(db, w.admin, { startMonth: 5, startDay: 1, endMonth: 9, endDay: 30 });
    const v = await getStatistics(db, w.admin, { p: "sasong" }, NOW);
    expect(v.range).toMatchObject({ from: "2026-05-01", to: "2026-09-30" });
    expect(v.seasonIsCustom).toBe(true);
    expect(await db.auditLog.count({ where: { action: "STATISTICS_SEASON_CHANGED" } })).toBe(1);
  });
});

describe("kvittots uppdelning", () => {
  it("avvisar en uppdelning som inte summerar till dagens summa eller en moms som är för stor, även direkt i databasen", async () => {
    const w = await world();
    await expect(w.closing("2026-11-24", { shopSalesOre: kr(5_000) })).rejects.toBeInstanceOf(ValidationError);
    await expect(w.closing("2026-11-24", { rangeSalesOre: null })).rejects.toBeInstanceOf(ValidationError);
    await expect(w.closing("2026-11-24", { vatOre: kr(20_000) })).rejects.toBeInstanceOf(ValidationError);
    const ok = await w.closing("2026-11-24");
    await expect(db.dailyClosing.update({ where: { id: ok.id }, data: { shopSalesOre: kr(1) } })).rejects.toThrow(); // spärr i databasen
    await expect(db.operatingCost.create({ data: { month: dateStringToDbDate("2026-11-15"), category: "GOLFSHOP", kind: "OTHER", amountOre: 1, createdById: w.admin.id } })).rejects.toThrow(); // måste vara månadens första dag
  });
});
