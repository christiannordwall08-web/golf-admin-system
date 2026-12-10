import { beforeEach, describe, expect, it } from "vitest";
import { dateStringToDbDate } from "@/domain/time";
import { approveWorkEntry, correctWorkEntry, listWorkEntries, workEntriesToCsv } from "@/modules/bollplockare/server/reports";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { listMyNotifications } from "@/server/services/notifications";
import { cancelOvertimeRequest, createOvertimeRequest, decideOvertimeRequest, listMyOvertime, listOvertimeForAdmin, listReportableShifts } from "@/server/services/overtime";
import { lockPayrollMonth, registerScheduledTime } from "@/server/services/payroll";
import { createShift } from "@/server/services/shifts";
import { getTimeRules, updateTimeRules } from "@/server/services/time-rules";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const BEFORE = new Date("2026-11-01T10:00:00Z");
const NOW = new Date("2026-11-20T18:00:00Z");
const RULE = { breakAfterMinutes: 300, breakMinutes: 30 };

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const eva = await makeEmployee(db, { firstName: "Eva", lastName: "Shop", category: "GOLFSHOP" });
  const dan = await makeEmployee(db, { firstName: "Dan", lastName: "Shop", category: "GOLFSHOP" });
  for (const e of [eva, dan]) await db.payRate.create({ data: { employeeId: e.employee.id, hourlyRateOre: 15_000, validFrom: dateStringToDbDate("2026-01-01"), createdById: admin.id } });
  const act = (u: { id: string }) => ({ id: u.id, role: "GOLFSHOP" as const });
  const shift = async (e: { employee: { id: string } }, date: string, from: string, to: string) => {
    const r = await createShift(db, admin, { employeeId: e.employee.id, date, from, to, publish: true, now: BEFORE });
    if (!r.ok) throw new Error("shift");
    return r.shiftId;
  };
  return { admin, adminUser, eva, dan, eAct: act(eva.user!), dAct: act(dan.user!), shift };
}
const entryOf = (shiftId: string) => db.workTimeEntry.findUniqueOrThrow({ where: { shiftId } });

describe("obetald rast", () => {
  it("regeln drar av rast för långa pass när golfshopens tid registreras, och bara för dem", async () => {
    const w = await world();
    await updateTimeRules(db, w.admin, RULE);
    const long = await w.shift(w.eva, "2026-11-10", "10:00", "15:00"); // 300 min
    const short = await w.shift(w.eva, "2026-11-11", "11:00", "15:00"); // 240 min
    await registerScheduledTime(db, w.admin, { from: "2026-11-01", to: "2026-11-30" }, NOW);
    expect(await entryOf(long)).toMatchObject({ scheduledMinutes: 300, registeredMinutes: 270, unpaidBreakMinutes: 30 });
    expect(await entryOf(short)).toMatchObject({ scheduledMinutes: 240, registeredMinutes: 240, unpaidBreakMinutes: 0 });
    expect(await db.auditLog.count({ where: { action: "TIME_RULES_CHANGED" } })).toBe(1);
  });

  it("utan regel dras ingenting av, och en ny regel ändrar aldrig redan registrerad tid", async () => {
    const w = await world();
    expect(await getTimeRules(db)).toEqual({ breakAfterMinutes: 0, breakMinutes: 0 });
    const s = await w.shift(w.eva, "2026-11-10", "10:00", "16:00");
    await registerScheduledTime(db, w.admin, { from: "2026-11-01", to: "2026-11-30" }, NOW);
    expect((await entryOf(s)).registeredMinutes).toBe(360);
    await updateTimeRules(db, w.admin, RULE);
    expect((await entryOf(s)).registeredMinutes).toBe(360);
  });

  it("bara Admin, och reglerna kontrolleras", async () => {
    const w = await world();
    await expect(updateTimeRules(db, w.eAct, RULE)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateTimeRules(db, w.admin, { breakAfterMinutes: 300, breakMinutes: 0 })).rejects.toBeInstanceOf(ValidationError);
    await expect(db.timeRules.create({ data: { id: "x", breakAfterMinutes: 5000, breakMinutes: 30, updatedAt: NOW } })).rejects.toThrow(); // databasen vägrar också
  });

  it("en korrigering behåller den automatiska rasten, räknar övertid, och Admin kan ändra rasten", async () => {
    const w = await world();
    await updateTimeRules(db, w.admin, RULE);
    const s = await w.shift(w.eva, "2026-11-10", "10:00", "15:00");
    await registerScheduledTime(db, w.admin, { from: "2026-11-01", to: "2026-11-30" }, NOW);
    const e = await entryOf(s);
    // personen stannade en timme längre; rasten ligger kvar: 360 totalt - 30 = 330. Övertiden är hela timmen (passet blev 60 min
    // längre än schemat), inte 30 min: tiden före rasten jämförs med schemats tid före rasten.
    const end = new Date(e.registeredEndsAt!.getTime() + 60 * 60_000);
    await correctWorkEntry(db, w.admin, e.id, { expectedVersion: e.version, reason: "Stannade och stängde", endedAt: end, now: NOW });
    expect(await entryOf(s)).toMatchObject({ registeredMinutes: 330, approvedMinutes: 330, unpaidBreakMinutes: 30, overtimeMinutes: 60 });
    // historiken sparar golfshopens tidigare rast (30), inte 0
    const hist = await db.workTimeCorrection.findFirstOrThrow({ where: { workTimeEntryId: e.id }, orderBy: { createdAt: "asc" } });
    expect((hist.detail as { pausedMinutes: number[] }).pausedMinutes).toEqual([30, 30]);
    const e2 = await entryOf(s);
    await correctWorkEntry(db, w.admin, e2.id, { expectedVersion: e2.version, reason: "Tog ingen rast", pausedMinutes: 0, now: NOW });
    expect(await entryOf(s)).toMatchObject({ registeredMinutes: 360, unpaidBreakMinutes: 0, overtimeMinutes: 60 });
  });

  it("rast och övertid syns i listan och i CSV-exporten", async () => {
    const w = await world();
    await updateTimeRules(db, w.admin, RULE);
    const s = await w.shift(w.eva, "2026-11-10", "10:00", "15:00");
    await registerScheduledTime(db, w.admin, { from: "2026-11-01", to: "2026-11-30" }, NOW);
    const rows = await listWorkEntries(db, w.admin, { from: "2026-11-01", to: "2026-11-30" });
    expect(rows[0]).toMatchObject({ pausedMinutes: 30, overtimeMinutes: 0, registeredMinutes: 270 });
    const csv = workEntriesToCsv(rows, [{ employeeName: "Eva Shop", date: "2026-11-30", minutesDelta: 15, amountDeltaOre: 3750, reason: "Rättning" }]);
    const [head, line, adj] = csv.replace("﻿", "").trim().split(/\r?\n/);
    expect(head).toContain("Obetald rast (min)");
    expect(head).toContain(";Övertid (min);");
    expect(head.endsWith("Semesterersättning 12 % (kr)")).toBe(true); // kontrollkolumnen ligger sist
    expect(line.split(";").length).toBe(head.split(";").length);
    expect(adj.split(";").length).toBe(head.split(";").length); // även justeringsraden har rätt antal kolumner
    void s;
  });
});

describe("extra tid", () => {
  async function ended() {
    const w = await world();
    const s = await w.shift(w.eva, "2026-11-10", "11:00", "15:00");
    return { ...w, s };
  }

  it("personen rapporterar, admin får en notis, godkänner, och tiden läggs till i registreringen", async () => {
    const w = await ended();
    expect((await listReportableShifts(db, w.eAct, "GOLFSHOP", NOW)).map((x) => x.id)).toEqual([w.s]);
    const r = await createOvertimeRequest(db, w.eAct, { category: "GOLFSHOP", shiftId: w.s, minutes: 45, note: "Kassan stämde inte" }, NOW);
    expect(r).toMatchObject({ status: "PENDING", minutes: 45, employeeName: "Eva Shop" });
    expect((await listMyNotifications(db, w.adminUser.id)).find((n) => n.type === "OVERTIME_REQUESTED")?.title).toContain("45 min");
    expect((await listReportableShifts(db, w.eAct, "GOLFSHOP", NOW)).length).toBe(0); // en väntande rapport per pass

    await decideOvertimeRequest(db, w.admin, r.id, { approve: true }, NOW);
    expect(await entryOf(w.s)).toMatchObject({ scheduledMinutes: 240, registeredMinutes: 285, overtimeMinutes: 45, status: "PRELIMINARY" });
    expect((await listMyNotifications(db, w.eva.user!.id)).find((n) => n.type === "OVERTIME_DECIDED")?.title).toBe("Din extra tid är godkänd");
    const mine = await listMyOvertime(db, w.eAct, "GOLFSHOP");
    expect(mine[0]).toMatchObject({ status: "APPROVED", minutes: 45 });
    // godkänner admin sedan registreringen blir det 285 godkända minuter
    await approveWorkEntry(db, w.admin, (await entryOf(w.s)).id, NOW);
    expect((await entryOf(w.s)).approvedMinutes).toBe(285);
  });

  it("extra tid på ett redan godkänt pass höjer godkänd tid och sparas i korrigeringshistoriken", async () => {
    const w = await ended();
    await registerScheduledTime(db, w.admin, { from: "2026-11-01", to: "2026-11-30" }, NOW);
    await approveWorkEntry(db, w.admin, (await entryOf(w.s)).id, NOW);
    const r = await createOvertimeRequest(db, w.eAct, { category: "GOLFSHOP", shiftId: w.s, minutes: 30, note: "Inventering" }, NOW);
    await decideOvertimeRequest(db, w.admin, r.id, { approve: true }, NOW);
    expect(await entryOf(w.s)).toMatchObject({ approvedMinutes: 270, registeredMinutes: 270, overtimeMinutes: 30, status: "CORRECTED" });
    const c = await db.workTimeCorrection.findFirstOrThrow({ where: { workTimeEntryId: (await entryOf(w.s)).id } });
    expect([c.previousApprovedMinutes, c.newApprovedMinutes]).toEqual([240, 270]);
    expect(c.reason).toContain("Godkänd extra tid");
  });

  it("ett nej kräver anledning, ändrar inget i tiden och personen ser den", async () => {
    const w = await ended();
    const r = await createOvertimeRequest(db, w.eAct, { category: "GOLFSHOP", shiftId: w.s, minutes: 30, note: "Stannade" }, NOW);
    await expect(decideOvertimeRequest(db, w.admin, r.id, { approve: false }, NOW)).rejects.toThrow(/anledning/);
    await decideOvertimeRequest(db, w.admin, r.id, { approve: false, comment: "Inte avtalat" }, NOW);
    expect(await db.workTimeEntry.count()).toBe(0);
    expect((await listMyOvertime(db, w.eAct, "GOLFSHOP"))[0]).toMatchObject({ status: "DENIED", decisionComment: "Inte avtalat" });
    await expect(decideOvertimeRequest(db, w.admin, r.id, { approve: true }, NOW)).rejects.toThrow(/redan avgjord/);
  });

  it("regler: eget och avslutat pass, rimlig tid och förklaring, en väntande per pass", async () => {
    const w = await ended();
    const others = await w.shift(w.dan, "2026-11-12", "11:00", "15:00");
    const future = await w.shift(w.eva, "2026-12-10", "11:00", "15:00");
    const base = { category: "GOLFSHOP" as const, shiftId: w.s, minutes: 30, note: "Stannade" };
    await expect(createOvertimeRequest(db, w.eAct, { ...base, shiftId: others }, NOW)).rejects.toBeInstanceOf(NotFoundError); // någon annans pass
    await expect(createOvertimeRequest(db, w.eAct, { ...base, shiftId: future }, NOW)).rejects.toThrow(/inte slut/);
    await expect(createOvertimeRequest(db, w.eAct, { ...base, minutes: 2 }, NOW)).rejects.toThrow(/mellan 5 och 480/);
    await expect(createOvertimeRequest(db, w.eAct, { ...base, minutes: 999 }, NOW)).rejects.toBeInstanceOf(ValidationError);
    await expect(createOvertimeRequest(db, w.eAct, { ...base, note: " " }, NOW)).rejects.toThrow(/varför/);
    await expect(createOvertimeRequest(db, w.eAct, base, new Date("2026-12-20T10:00:00Z"))).rejects.toThrow(/31 dagar/);
    await createOvertimeRequest(db, w.eAct, base, NOW);
    await expect(createOvertimeRequest(db, w.eAct, base, NOW)).rejects.toBeInstanceOf(ConflictError);
    await expect(createOvertimeRequest(db, w.adminUser as never, base, NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("personen kan avbryta sin rapport, men bara sin egen och bara medan den väntar", async () => {
    const w = await ended();
    const r = await createOvertimeRequest(db, w.eAct, { category: "GOLFSHOP", shiftId: w.s, minutes: 30, note: "Stannade" }, NOW);
    await expect(cancelOvertimeRequest(db, w.dAct, r.id, NOW)).rejects.toBeInstanceOf(NotFoundError);
    await cancelOvertimeRequest(db, w.eAct, r.id, NOW);
    await expect(cancelOvertimeRequest(db, w.eAct, r.id, NOW)).rejects.toThrow(/redan avgjord/);
    await expect(decideOvertimeRequest(db, w.admin, r.id, { approve: true }, NOW)).rejects.toThrow(/redan avgjord/);
  });

  it("bara Admin svarar, två admins samtidigt ger ett svar, och en låst månad kan inte ändras", async () => {
    const w = await ended();
    const r = await createOvertimeRequest(db, w.eAct, { category: "GOLFSHOP", shiftId: w.s, minutes: 30, note: "Stannade" }, NOW);
    await expect(decideOvertimeRequest(db, w.eAct, r.id, { approve: true }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    const other = await makeAdmin(db, "Berit");
    const res = await Promise.allSettled([
      decideOvertimeRequest(db, w.admin, r.id, { approve: true }, NOW),
      decideOvertimeRequest(db, { id: other.id, role: "ADMIN" }, r.id, { approve: false, comment: "Nej" }, NOW),
    ]);
    expect(res.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((await listOvertimeForAdmin(db, w.admin)).pending).toHaveLength(0);
    await expect(listOvertimeForAdmin(db, w.eAct)).rejects.toBeInstanceOf(ForbiddenError);
    // låst månad
    const s2 = await w.shift(w.dan, "2026-11-13", "11:00", "15:00");
    const r2 = await createOvertimeRequest(db, w.dAct, { category: "GOLFSHOP", shiftId: s2, minutes: 20, note: "Stannade" }, NOW);
    await registerScheduledTime(db, w.admin, { from: "2026-11-01", to: "2026-11-30" }, NOW);
    const entries = await db.workTimeEntry.findMany();
    const LATER = new Date("2026-12-02T10:00:00Z");
    for (const e of entries) await approveWorkEntry(db, w.admin, e.id, LATER);
    // en väntande rapport hindrar låsningen (annars fastnar den för alltid)
    await expect(lockPayrollMonth(db, w.admin, { year: 2026, month: 11 }, LATER)).rejects.toThrow(/1 rapport om extra tid som väntar på svar/);
    expect((await db.monthlyPayrollReport.findFirst({ where: { year: 2026, month: 11 } }))?.status ?? "DRAFT").toBe("DRAFT");
    // Rapporter som ändå väntar i en låst månad (låsta före regeln, eller skickade precis samtidigt) kan besvaras:
    await db.overtimeRequest.update({ where: { id: r2.id }, data: { status: "CANCELLED" } });
    await lockPayrollMonth(db, w.admin, { year: 2026, month: 11 }, LATER);
    await db.overtimeRequest.update({ where: { id: r2.id }, data: { status: "PENDING" } });
    const before = await entryOf(s2);
    // ja → en justering i den låsta rapporten (registreringen och det frysta underlaget ändras inte)
    expect(await decideOvertimeRequest(db, w.admin, r2.id, { approve: true }, LATER)).toEqual({ asAdjustment: true });
    const adj = await db.payrollAdjustment.findFirstOrThrow();
    expect(adj).toMatchObject({ employeeId: w.dan.employee.id, minutesDelta: 20, amountDeltaOre: 5_000, workTimeEntryId: before.id });
    expect(await entryOf(s2)).toMatchObject({ registeredMinutes: before.registeredMinutes, approvedMinutes: before.approvedMinutes, version: before.version });
    expect(await db.overtimeRequest.findUniqueOrThrow({ where: { id: r2.id } })).toMatchObject({ status: "APPROVED", decidedById: w.admin.id });
    expect((await listMyNotifications(db, w.dan.user!.id)).find((n) => n.type === "OVERTIME_DECIDED")?.body).toContain("justering");
    // nej → nekas som vanligt, ingen justering
    const legacy = await db.overtimeRequest.create({ data: { employeeId: w.eva.employee.id, shiftId: w.s, workDate: dateStringToDbDate("2026-11-10"), minutes: 15, note: "Sent" } });
    await decideOvertimeRequest(db, w.admin, legacy.id, { approve: false, comment: "Inte avtalat" }, LATER);
    expect((await db.overtimeRequest.findUniqueOrThrow({ where: { id: legacy.id } })).status).toBe("DENIED");
    expect(await db.payrollAdjustment.count()).toBe(1);
    expect((await listOvertimeForAdmin(db, w.admin)).pending).toHaveLength(0);
    await expect(createOvertimeRequest(db, w.eAct, { category: "GOLFSHOP", shiftId: w.s, minutes: 20, note: "Sent" }, NOW)).rejects.toThrow(/låst/);
  });
});
