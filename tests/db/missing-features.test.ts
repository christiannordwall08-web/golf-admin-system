import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { workEntriesToCsv, listWorkEntries } from "@/modules/bollplockare/server/reports";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/errors";
import { getTeamMonth } from "@/server/queries/team";
import { listMyNotifications } from "@/server/services/notifications";
import { lockPayrollMonth, reopenPayrollMonth, registerScheduledTime, approveAllCleanEntries } from "@/server/services/payroll";
import { addPayrollAdjustment, listPayrollAdjustments } from "@/server/services/payroll-adjustments";
import { createShift } from "@/server/services/shifts";
import { cancelTimeOffRequest, createTimeOffRequest, decideTimeOffRequest, listMyTimeOff, listTimeOffForAdmin, timeOffOn } from "@/server/services/time-off";
import { makeAdmin, makeEmployee, makeShift, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-24T11:00:00Z"); // tisdag 24 nov

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const act = (u: { id: string }, role: "GOLFSHOP" | "BOLLPLOCKARE" = "GOLFSHOP") => ({ id: u.id, role });
  const eva = await makeEmployee(db, { firstName: "Eva", lastName: "Shop" });
  const dan = await makeEmployee(db, { firstName: "Dan", lastName: "Shop" });
  const bo = await makeEmployee(db, { firstName: "Bo", lastName: "Boll", category: "BOLLPLOCKARE" });
  for (const e of [eva, dan]) await db.payRate.create({ data: { employeeId: e.employee.id, hourlyRateOre: 15_000, validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
  return { admin, adminUser, eva, dan, bo, eAct: act(eva.user!), dAct: act(dan.user!), bAct: act(bo.user!, "BOLLPLOCKARE") };
}

describe("ledighet och tillgänglighet", () => {
  it("personalen ansöker, admin får en notis, svarar, och personen får en notis med svaret", async () => {
    const w = await world();
    const r = await createTimeOffRequest(db, w.eAct, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: "2026-12-12", endDate: "2026-12-14", note: "Bröllop" }, NOW);
    expect(r).toMatchObject({ status: "PENDING", employeeName: "Eva Shop", startDate: "2026-12-12", endDate: "2026-12-14" });
    const adminN = (await listMyNotifications(db, w.adminUser.id)).find((n) => n.type === "TIME_OFF_REQUESTED");
    expect(adminN).toMatchObject({ title: "Eva Shop ansöker om ledighet", linkPath: "/admin/ledighet" });
    expect(adminN?.body).toContain("Bröllop");

    await expect(decideTimeOffRequest(db, w.eAct, r.id, { approve: true }, NOW)).rejects.toBeInstanceOf(ForbiddenError); // personalen kan inte godkänna sig själv
    await expect(decideTimeOffRequest(db, w.admin, r.id, { approve: false, comment: " " }, NOW)).rejects.toThrow(/anledning/);
    await decideTimeOffRequest(db, w.admin, r.id, { approve: true, comment: "Trevlig fest" }, NOW);
    const n = (await listMyNotifications(db, w.eva.user!.id)).find((x) => x.type === "TIME_OFF_DECIDED");
    expect(n).toMatchObject({ title: "Din ledighet är godkänd", linkPath: "/golfshop/ledighet" });
    const mine = await listMyTimeOff(db, w.eAct, "GOLFSHOP", NOW);
    expect(mine.upcoming[0]).toMatchObject({ status: "APPROVED", decisionComment: "Trevlig fest", decidedBy: "Adam" });
    await expect(decideTimeOffRequest(db, w.admin, r.id, { approve: false, comment: "Ångrade mig" }, NOW)).rejects.toThrow(/redan avgjord/);
    expect(await db.auditLog.count({ where: { action: { in: ["TIME_OFF_REQUESTED", "TIME_OFF_APPROVED"] } } })).toBe(2);
  });

  it("ett nej kräver anledning och personen ser den; två admins som svarar samtidigt ger ett svar", async () => {
    const w = await world();
    const r = await createTimeOffRequest(db, w.eAct, { category: "GOLFSHOP", kind: "VACATION", startDate: "2026-12-20", endDate: "2026-12-27" }, NOW);
    const other = await makeAdmin(db, "Berit");
    const results = await Promise.allSettled([
      decideTimeOffRequest(db, w.admin, r.id, { approve: true }, NOW),
      decideTimeOffRequest(db, { id: other.id, role: "ADMIN" }, r.id, { approve: false, comment: "Redan fullt" }, NOW),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const r2 = await createTimeOffRequest(db, w.dAct, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: "2026-12-05", endDate: "2026-12-05" }, NOW);
    await decideTimeOffRequest(db, w.admin, r2.id, { approve: false, comment: "Vi är för få den dagen" }, NOW);
    expect((await listMyTimeOff(db, w.dAct, "GOLFSHOP", NOW)).upcoming[0]).toMatchObject({ status: "DENIED", decisionComment: "Vi är för få den dagen" });
  });

  it("ogiltiga ansökningar nekas: dagar som varit, slut före start, för långt, överlapp, fel grupp, okänd typ", async () => {
    const w = await world();
    const go = (over: Record<string, string>) => createTimeOffRequest(db, w.eAct, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: "2026-12-01", endDate: "2026-12-02", ...over }, NOW);
    await expect(go({ startDate: "2026-11-20", endDate: "2026-11-22" })).rejects.toThrow(/redan varit/);
    await expect(go({ startDate: "2026-12-05", endDate: "2026-12-01" })).rejects.toThrow(/före/);
    await expect(go({ startDate: "2026-12-01", endDate: "2027-04-01" })).rejects.toThrow(/Högst 92/);
    await expect(go({ kind: "SJUK" })).rejects.toBeInstanceOf(ValidationError);
    await expect(go({ startDate: "nu", endDate: "snart" })).rejects.toBeInstanceOf(ValidationError);
    await go({});
    await expect(go({ startDate: "2026-12-02", endDate: "2026-12-04" })).rejects.toThrow(/överlappar/);
    await expect(createTimeOffRequest(db, w.eAct, { category: "BOLLPLOCKARE", kind: "UNAVAILABLE", startDate: "2026-12-10", endDate: "2026-12-10" }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createTimeOffRequest(db, w.admin, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: "2026-12-10", endDate: "2026-12-10" }, NOW)).rejects.toBeInstanceOf(ForbiddenError); // admin har ingen egen anställning här
  });

  it("personen kan avbryta sin ansökan (och godkänd ledighet), men inte någon annans; admin notifieras", async () => {
    const w = await world();
    const r = await createTimeOffRequest(db, w.eAct, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: "2026-12-08", endDate: "2026-12-09" }, NOW);
    await expect(cancelTimeOffRequest(db, w.dAct, r.id, NOW)).rejects.toThrow(/finns inte/);
    await decideTimeOffRequest(db, w.admin, r.id, { approve: true }, NOW);
    await cancelTimeOffRequest(db, w.eAct, r.id, NOW);
    expect((await listMyTimeOff(db, w.eAct, "GOLFSHOP", NOW)).past[0]).toMatchObject({ status: "CANCELLED" });
    expect((await listMyNotifications(db, w.adminUser.id)).some((n) => n.type === "TIME_OFF_CANCELLED" && n.title.includes("godkända"))).toBe(true);
    await expect(cancelTimeOffRequest(db, w.eAct, r.id, NOW)).rejects.toThrow(/inte avbrytas|går inte/);
    // en avbruten ansökan hindrar inte en ny samma dagar
    await createTimeOffRequest(db, w.eAct, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: "2026-12-08", endDate: "2026-12-09" }, NOW);
  });

  it("admin ser väntande och godkända med pass som krockar, och schemaläggning varnar (som går att bekräfta)", async () => {
    const w = await world();
    const clash = await makeShift(db, { employeeId: w.eva.employee.id, createdById: w.adminUser.id, date: "2026-12-12", from: "11:00", to: "15:00", publicationStatus: "PUBLISHED" });
    const r = await createTimeOffRequest(db, w.eAct, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: "2026-12-12", endDate: "2026-12-13" }, NOW);
    let overview = await listTimeOffForAdmin(db, w.admin, NOW);
    expect(overview.pending).toHaveLength(1);
    expect(overview.pending[0].conflicts).toEqual([{ shiftId: clash.id, date: "2026-12-12", category: "GOLFSHOP", outcome: "RELEASE" }]);
    await expect(listTimeOffForAdmin(db, w.eAct, NOW)).rejects.toBeInstanceOf(ForbiddenError);

    // varning redan vid väntande ansökan
    expect(await timeOffOn(db, w.eva.employee.id, "2026-12-13")).toMatchObject({ status: "PENDING" });
    expect(await timeOffOn(db, w.eva.employee.id, "2026-12-14")).toBeNull();
    const warn = await createShift(db, w.admin, { employeeId: w.eva.employee.id, date: "2026-12-13", from: "11:00", to: "15:00", now: NOW });
    expect(warn).toMatchObject({ ok: false, needsConfirm: true });
    expect(!warn.ok && warn.issues.map((i) => i.code)).toContain("EMPLOYEE_TIME_OFF");
    expect(!warn.ok && warn.issues.find((i) => i.code === "EMPLOYEE_TIME_OFF")?.message).toContain("ansökt");
    await decideTimeOffRequest(db, w.admin, r.id, { approve: true }, NOW);
    overview = await listTimeOffForAdmin(db, w.admin, NOW);
    expect(overview.upcoming).toHaveLength(1);
    const warn2 = await createShift(db, w.admin, { employeeId: w.eva.employee.id, date: "2026-12-13", from: "11:00", to: "15:00", now: NOW });
    expect(!warn2.ok && warn2.issues.find((i) => i.code === "EMPLOYEE_TIME_OFF")?.message).toContain("godkänd");
    // bekräftad schemaläggning går igenom, och andra dagar och personer varnas inte
    expect(await createShift(db, w.admin, { employeeId: w.eva.employee.id, date: "2026-12-13", from: "11:00", to: "15:00", confirmWarnings: true, now: NOW })).toMatchObject({ ok: true });
    expect(await createShift(db, w.admin, { employeeId: w.dan.employee.id, date: "2026-12-13", from: "11:00", to: "15:00", now: NOW })).toMatchObject({ ok: true });
    expect(await createShift(db, w.admin, { employeeId: w.eva.employee.id, date: "2026-12-14", from: "11:00", to: "15:00", now: NOW })).toMatchObject({ ok: true });
  });
});

describe("kollegors schema (Vem jobbar)", () => {
  it("visar publicerade pass i min egen grupp med namn, markerar mina, och döljer utkast, inställda pass och andra grupper", async () => {
    const w = await world();
    const mk = (employeeId: string, date: string, over: Record<string, unknown> = {}) => makeShift(db, { employeeId, createdById: w.adminUser.id, date, from: "11:00", to: "15:00", publicationStatus: "PUBLISHED", ...over });
    await mk(w.eva.employee.id, "2026-12-02");
    await mk(w.dan.employee.id, "2026-12-02");
    await mk(w.dan.employee.id, "2026-12-03", { publicationStatus: "DRAFT" });
    const cancelled = await mk(w.dan.employee.id, "2026-12-04");
    await db.shift.update({ where: { id: cancelled.id }, data: { workStatus: "CANCELLED", cancelledAt: NOW } });
    await mk(w.bo.employee.id, "2026-12-02", { category: "BOLLPLOCKARE" });
    await mk(w.dan.employee.id, "2027-01-05");

    const team = await getTeamMonth(db, w.eAct, { userId: w.eva.user!.id, category: "GOLFSHOP", year: 2026, month: 12, now: NOW });
    expect(team.map((t) => [t.employeeName, t.localDate, t.mine]).sort()).toEqual([["Dan Shop", "2026-12-02", false], ["Eva Shop", "2026-12-02", true]]);
    expect(Object.keys(team[0]).sort()).not.toEqual(expect.arrayContaining(["approvalStatus", "hourlyRateOre"])); // inget om bekräftelse eller lön
    // bollplockaren ser bara sin grupp
    const boll = await getTeamMonth(db, w.bAct, { userId: w.bo.user!.id, category: "BOLLPLOCKARE", year: 2026, month: 12, now: NOW });
    expect(boll.map((t) => t.employeeName)).toEqual(["Bo Boll"]);
    // utan anställning i gruppen, eller utan behörighet: nej
    await expect(getTeamMonth(db, w.eAct, { userId: w.eva.user!.id, category: "BOLLPLOCKARE", year: 2026, month: 12, now: NOW })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("justering i låst månad", () => {
  async function lockedOctober() {
    const w = await world();
    await makeShift(db, { employeeId: w.eva.employee.id, createdById: w.adminUser.id, date: "2026-10-05", from: "11:00", to: "15:00", publicationStatus: "PUBLISHED" });
    await registerScheduledTime(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await approveAllCleanEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" }, NOW);
    await lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW);
    return w;
  }

  it("lägger till en spårbar justering utan att röra det frysta underlaget; belopp enligt timlönen, plus och minus, notis till personen", async () => {
    const w = await lockedOctober();
    const frozenBefore = await db.payrollReportLine.findMany();
    const plus = await addPayrollAdjustment(db, w.admin, { year: 2026, month: 10, employeeId: w.eva.employee.id, minutesDelta: 90, date: "2026-10-05", reason: "Glömd timme och en halv" }, NOW);
    expect(plus).toMatchObject({ minutesDelta: 90, amountDeltaOre: 22_500, employeeName: "Eva Shop", date: "2026-10-05" });
    const minus = await addPayrollAdjustment(db, w.admin, { year: 2026, month: 10, employeeId: w.eva.employee.id, minutesDelta: -30, reason: "Överrapporterat" }, NOW);
    expect(minus).toMatchObject({ minutesDelta: -30, amountDeltaOre: -7_500, date: "2026-10-31" }); // standard: månadens sista dag
    expect(await db.payrollReportLine.findMany()).toEqual(frozenBefore); // det frysta underlaget är oförändrat
    expect((await listPayrollAdjustments(db, w.admin, 2026, 10)).map((a) => [a.minutesDelta, a.amountDeltaOre])).toEqual([[90, 22_500], [-30, -7_500]]);
    expect((await listMyNotifications(db, w.eva.user!.id)).some((n) => n.type === "WORKTIME_CORRECTED" && n.body?.includes("Glömd timme"))).toBe(true);
    expect(await db.auditLog.count({ where: { action: "PAYROLL_ADJUSTED" } })).toBe(2);
    // justeringarna följer med i CSV-exporten som egna rader
    const rows = await listWorkEntries(db, w.admin, { from: "2026-10-01", to: "2026-10-31" });
    const csv = workEntriesToCsv(rows, await listPayrollAdjustments(db, w.admin, 2026, 10));
    expect(csv).toContain("Justering: Glömd timme och en halv");
    expect(csv).toMatch(/Eva Shop;2026-10-05;.*;90;1,50;Justering: Glömd timme och en halv;.*;225,00/);
    expect(csv).toMatch(/;-30;-0,50;Justering: Överrapporterat;.*;-75,00/);
  });

  it("kräver låst månad, rätt datum, anledning, timlön och behörighet", async () => {
    const w = await lockedOctober();
    const base = { year: 2026, month: 10, employeeId: w.eva.employee.id, minutesDelta: 30, reason: "Rättning av fel" };
    await expect(addPayrollAdjustment(db, w.eAct, base, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(addPayrollAdjustment(db, w.admin, { ...base, year: 2026, month: 9 }, NOW)).rejects.toThrow(/inte låst/);
    await expect(addPayrollAdjustment(db, w.admin, { ...base, date: "2026-11-02" }, NOW)).rejects.toThrow(/låsta månaden/);
    await expect(addPayrollAdjustment(db, w.admin, { ...base, reason: "x" }, NOW)).rejects.toThrow(/anledning/);
    await expect(addPayrollAdjustment(db, w.admin, { ...base, minutesDelta: 0 }, NOW)).rejects.toThrow(/0 minuter/);
    await expect(addPayrollAdjustment(db, w.admin, { ...base, minutesDelta: 2000 }, NOW)).rejects.toThrow(/24 timmar/);
    await expect(addPayrollAdjustment(db, w.admin, { ...base, employeeId: "finns-inte" }, NOW)).rejects.toThrow(/finns inte/);
    const noRate = await makeEmployee(db, { firstName: "Nils", lastName: "Utanlön" });
    await expect(addPayrollAdjustment(db, w.admin, { ...base, employeeId: noRate.employee.id }, NOW)).rejects.toThrow(/Timlön saknas/);
    await db.employee.update({ where: { id: noRate.employee.id }, data: { hourlyPaid: false } });
    await expect(addPayrollAdjustment(db, w.admin, { ...base, employeeId: noRate.employee.id }, NOW)).rejects.toThrow(/timlön/);
    expect(await db.payrollAdjustment.count()).toBe(0);
  });

  it("en månad med justeringar kan inte öppnas igen (annars räknas samma ändring två gånger); utan justeringar går det", async () => {
    const w = await lockedOctober();
    await addPayrollAdjustment(db, w.admin, { year: 2026, month: 10, employeeId: w.eva.employee.id, minutesDelta: 15, reason: "Kort rättning" }, NOW);
    await expect(reopenPayrollMonth(db, w.admin, { year: 2026, month: 10, reason: "Vill rätta direkt" })).rejects.toThrow(/justering/);
    await expect(reopenPayrollMonth(db, w.admin, { year: 2026, month: 10, reason: "x" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("öppna månaden fungerar som förut när inga justeringar finns, och schemat är fortfarande låst medan månaden är låst", async () => {
    const w = await lockedOctober();
    await expect(createShift(db, w.admin, { employeeId: w.eva.employee.id, date: "2026-10-20", from: "11:00", to: "15:00", now: NOW })).resolves.toMatchObject({ ok: false });
    await reopenPayrollMonth(db, w.admin, { year: 2026, month: 10, reason: "Behöver rätta ett pass" });
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 10 }, NOW)).resolves.toBeDefined();
    expect(ConflictError).toBeDefined();
  });
});
