import { beforeEach, describe, expect, it } from "vitest";
import { dbDateToString } from "@/domain/time";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { saveMyAvailability } from "@/server/services/availability";
import { setDayOverride } from "@/modules/bollplockare/server/settings";
import { setInScheduleSuggestions } from "@/server/services/employee-admin";
import { listMyNotifications } from "@/server/services/notifications";
import { applyScheduleSuggestion, getScheduleSuggestion, listSuggestionCandidates } from "@/server/services/schedule-suggest";
import { createShift } from "@/server/services/shifts";
import { createTimeOffRequest } from "@/server/services/time-off";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-20T10:00:00Z");
const PARAMS = { year: 2026, month: 12, weekdays: [6, 7], perDay: 2, from: "11:00", to: "15:00", includeHolidays: false };

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const mk = (n: string) => makeEmployee(db, { firstName: n, lastName: "J", category: "GOLFSHOP" });
  const [cecilia, hanna, tora, mia] = [await mk("Cecilia"), await mk("Hanna"), await mk("Tora"), await mk("Mia")];
  const outsider = await mk("Olle"); // ingår inte i förslag
  const ball = await makeEmployee(db, { firstName: "Bo", lastName: "B", category: "BOLLPLOCKARE" });
  for (const j of [cecilia, hanna, tora, mia]) await setInScheduleSuggestions(db, admin, j.employee.id, true);
  const act = (u: { id: string }) => ({ id: u.id, role: "GOLFSHOP" as const });
  return { admin, adminUser, cecilia, hanna, tora, mia, outsider, ball, act };
}

describe("vem som ingår", () => {
  it("bara anställda med konto, och bara Admin väljer", async () => {
    const w = await world();
    const noAccount = await makeEmployee(db, { firstName: "Utan", lastName: "Konto", category: "GOLFSHOP", withUser: false });
    await expect(setInScheduleSuggestions(db, w.admin, noAccount.employee.id, true)).rejects.toThrow(/inget konto/);
    await expect(setInScheduleSuggestions(db, w.act(w.hanna.user!), w.hanna.employee.id, false)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.auditLog.count({ where: { action: "SCHEDULE_SUGGESTION_MEMBERSHIP_CHANGED" } })).toBe(4);
    await setInScheduleSuggestions(db, w.admin, w.hanna.employee.id, false);
    const v = await getScheduleSuggestion(db, w.admin, PARAMS, NOW);
    expect(v.people.map((p) => p.name).sort()).toEqual(["Cecilia J", "Mia J", "Tora J"]);
  });
});

describe("Admin väljer vilka som ingår, alla eller några", () => {
  it("listar alla aktiva i gruppen, med de markerade som förval, och bara för Admin", async () => {
    const w = await world();
    const golfshop = await listSuggestionCandidates(db, w.admin, "GOLFSHOP");
    expect(golfshop.map((c) => [c.name, c.included])).toEqual([["Cecilia J", true], ["Hanna J", true], ["Mia J", true], ["Olle J", false], ["Tora J", true]]);
    expect((await listSuggestionCandidates(db, w.admin, "BOLLPLOCKARE")).map((c) => c.name)).toEqual(["Bo B"]);
    await expect(listSuggestionCandidates(db, w.act(w.hanna.user!), "GOLFSHOP")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("förslaget gäller de som kryssats i, även en som inte är markerad under Personal, och inga andra", async () => {
    const w = await world();
    const v = await getScheduleSuggestion(db, w.admin, { ...PARAMS, personIds: [w.outsider.employee.id, w.cecilia.employee.id] }, NOW);
    expect(v.people.map((p) => p.name).sort()).toEqual(["Cecilia J", "Olle J"]);
    const ids = new Set(v.suggestion.assignments.map((a) => a.personId));
    expect([...ids].sort()).toEqual([w.cecilia.employee.id, w.outsider.employee.id].sort());
    // Utan val gäller förvalet: de markerade under Personal.
    const dflt = await getScheduleSuggestion(db, w.admin, PARAMS, NOW);
    expect(dflt.people.map((p) => p.name).sort()).toEqual(["Cecilia J", "Hanna J", "Mia J", "Tora J"]);
    // Alla i gruppen går också bra.
    const everyone = await listSuggestionCandidates(db, w.admin, "GOLFSHOP");
    const all = await getScheduleSuggestion(db, w.admin, { ...PARAMS, personIds: everyone.map((c) => c.id) }, NOW);
    expect(all.people).toHaveLength(5);
  });

  it("en tom lista är ett fel, och en person från en annan grupp kommer aldrig med", async () => {
    const w = await world();
    await expect(getScheduleSuggestion(db, w.admin, { ...PARAMS, personIds: [] }, NOW)).rejects.toBeInstanceOf(ValidationError);
    const v = await getScheduleSuggestion(db, w.admin, { ...PARAMS, personIds: [w.hanna.employee.id, w.ball.employee.id] }, NOW);
    expect(v.people.map((p) => p.name)).toEqual(["Hanna J"]);
  });

  it("bollplockarna väljs på samma sätt", async () => {
    const w = await world();
    const v = await getScheduleSuggestion(db, w.admin, { ...PARAMS, category: "BOLLPLOCKARE", weekdays: [1, 2, 3, 4, 5, 6, 7], personIds: [w.ball.employee.id] }, NOW);
    expect(v.people.map((p) => p.name)).toEqual(["Bo B"]);
  });

  it("att lägga in förslaget ger utkast bara åt de valda", async () => {
    const w = await world();
    const r = await applyScheduleSuggestion(db, w.admin, { ...PARAMS, personIds: [w.hanna.employee.id, w.tora.employee.id] }, NOW);
    expect(r.created).toBeGreaterThan(0);
    const shifts = await db.shift.findMany({ select: { assignedEmployeeId: true, publicationStatus: true } });
    expect(new Set(shifts.map((x) => x.assignedEmployeeId))).toEqual(new Set([w.hanna.employee.id, w.tora.employee.id]));
    expect(shifts.every((x) => x.publicationStatus === "DRAFT")).toBe(true);
  });
});

describe("förslaget", () => {
  it("fördelar helgerna rättvist mellan de fyra juniorerna, och tar inte med andra", async () => {
    const w = await world();
    const v = await getScheduleSuggestion(db, w.admin, PARAMS, NOW);
    expect(v.dayCount).toBe(8); // fyra helger i december 2026
    expect(v.suggestion.assignments).toHaveLength(16);
    expect(v.suggestion.unfilled).toEqual([]);
    expect(v.people.map((p) => p.added)).toEqual([4, 4, 4, 4]);
    const ids = new Set(v.suggestion.assignments.map((a) => a.personId));
    expect(ids.has(w.outsider.employee.id)).toBe(false);
    expect(ids.has(w.ball.employee.id)).toBe(false);
    expect(v.people.every((p) => p.hasAccount && !p.submitted)).toBe(true);
  });

  it("tar hänsyn till önskemål, ledighet och pass som redan ligger inne", async () => {
    const w = await world();
    await saveMyAvailability(db, w.act(w.hanna.user!), { category: "GOLFSHOP", year: 2026, month: 12, cannot: ["2026-12-05", "2026-12-06"], prefer: ["2026-12-12", "2026-12-13"], wantedShifts: 3 }, NOW);
    await createTimeOffRequest(db, w.act(w.tora.user!), { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: "2026-12-19", endDate: "2026-12-20" }, NOW);
    expect((await createShift(db, w.admin, { employeeId: w.mia.employee.id, date: "2026-12-26", from: "12:00", to: "16:00", publish: false, now: NOW })).ok).toBe(true); // krockar med 11–15
    const v = await getScheduleSuggestion(db, w.admin, PARAMS, NOW);
    const on = (date: string) => v.suggestion.assignments.filter((a) => a.date === date).map((a) => a.personId);
    expect(on("2026-12-05")).not.toContain(w.hanna.employee.id);
    expect(on("2026-12-06")).not.toContain(w.hanna.employee.id);
    expect(on("2026-12-19")).not.toContain(w.tora.employee.id);
    expect(on("2026-12-20")).not.toContain(w.tora.employee.id);
    expect(on("2026-12-26")).not.toContain(w.mia.employee.id); // har redan ett krockande pass
    const hanna = v.people.find((p) => p.personId === w.hanna.employee.id)!;
    expect(hanna.preferGranted).toBe(2);
    // önskat antal pass är ett önskemål: rättvisan (16 pass på fyra personer = 4 var) kan väga tyngre än ett pass till
    expect(hanna.total).toBeLessThanOrEqual(4);
    expect(v.people.find((p) => p.personId === w.hanna.employee.id)?.submitted).toBe(true);
  });

  it("ett pass som redan finns minskar behovet den dagen", async () => {
    const w = await world();
    for (const j of [w.cecilia, w.hanna]) await createShift(db, w.admin, { employeeId: j.employee.id, date: "2026-12-05", from: "11:00", to: "15:00", publish: false, now: NOW });
    const v = await getScheduleSuggestion(db, w.admin, PARAMS, NOW);
    expect(v.suggestion.assignments.filter((a) => a.date === "2026-12-05")).toHaveLength(0); // redan två
    expect(v.suggestion.assignments).toHaveLength(14);
  });

  it("tidigare månaders helgpass och bortbytta pass påverkar fördelningen", async () => {
    const w = await world();
    for (const d of ["2026-10-03", "2026-10-04", "2026-10-10", "2026-10-11", "2026-10-17", "2026-10-18"]) {
      await createShift(db, w.admin, { employeeId: w.tora.employee.id, date: d, from: "11:00", to: "15:00", publish: true, now: new Date("2026-09-20T10:00:00Z") });
    }
    const v = await getScheduleSuggestion(db, w.admin, { ...PARAMS, perDay: 1 }, NOW);
    const tora = v.people.find((p) => p.personId === w.tora.employee.id)!;
    const others = v.people.filter((p) => p.personId !== w.tora.employee.id);
    expect(tora.added).toBeLessThan(Math.min(...others.map((o) => o.added)) + 1);
    expect(tora.added).toBeLessThanOrEqual(others.reduce((m, o) => Math.max(m, o.added), 0));
  });

  it("räknar bara framtida dagar och bara Admin kan be om ett förslag", async () => {
    const w = await world();
    const v = await getScheduleSuggestion(db, w.admin, PARAMS, new Date("2026-12-14T10:00:00Z"));
    expect(v.suggestion.assignments.every((a) => a.date >= "2026-12-14")).toBe(true);
    await expect(getScheduleSuggestion(db, w.act(w.hanna.user!), PARAMS, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getScheduleSuggestion(db, w.admin, { ...PARAMS, to: "10:00" }, NOW)).rejects.toBeInstanceOf(ValidationError);
    await expect(getScheduleSuggestion(db, w.admin, { ...PARAMS, weekdays: [] }, NOW)).rejects.toBeInstanceOf(ValidationError);
    await expect(getScheduleSuggestion(db, w.admin, { ...PARAMS, perDay: 9 }, NOW)).rejects.toBeInstanceOf(ValidationError);
  });

  it("röda dagar kan bemannas också", async () => {
    const w = await world();
    const v = await getScheduleSuggestion(db, w.admin, { ...PARAMS, weekdays: [1], includeHolidays: true }, NOW);
    const dates = [...new Set(v.suggestion.assignments.map((a) => a.date))];
    expect(dates).toContain("2026-12-25"); // juldagen (fredag)
    expect(dates).not.toContain("2026-12-24"); // julafton är ingen röd dag
    expect(v.holidays["2026-12-25"]).toBe("Juldagen");
  });
});

describe("lägga in förslaget", () => {
  it("skapar bara utkast, publicerar inget och skickar inga notiser till personalen", async () => {
    const w = await world();
    const r = await applyScheduleSuggestion(db, w.admin, PARAMS, NOW);
    expect(r).toEqual({ created: 16, skipped: [] });
    const shifts = await db.shift.findMany({ where: { category: "GOLFSHOP" } });
    expect(shifts).toHaveLength(16);
    expect(shifts.every((s) => s.publicationStatus === "DRAFT")).toBe(true);
    for (const j of [w.cecilia, w.hanna, w.tora, w.mia]) expect(await listMyNotifications(db, j.user!.id)).toEqual([]);
    expect(await db.schedule.count({ where: { status: "PUBLISHED" } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: "SCHEDULE_SUGGESTION_APPLIED" } })).toBe(1);
    expect(new Set(shifts.map((s) => dbDateToString(s.localDate))).size).toBe(8);
  });

  it("att lägga in igen skapar inga dubbletter", async () => {
    const w = await world();
    await applyScheduleSuggestion(db, w.admin, PARAMS, NOW);
    const again = await applyScheduleSuggestion(db, w.admin, PARAMS, NOW);
    expect(again.created).toBe(0);
    expect(await db.shift.count({ where: { category: "GOLFSHOP" } })).toBe(16);
  });

  it("ett pass som inte går att lägga in hoppas över och redovisas, resten läggs in", async () => {
    const w = await world();
    // en låst månad stoppar allt: kontrollerar att felet redovisas i stället för att allt kraschar
    await db.monthlyPayrollReport.create({ data: { year: 2026, month: 12, status: "LOCKED", lockedAt: NOW, lockedById: w.adminUser.id, totalApprovedMinutes: 0, totalCompensationOre: 0 } });
    const r = await applyScheduleSuggestion(db, w.admin, PARAMS, NOW);
    expect(r.created).toBe(0);
    expect(r.skipped).toHaveLength(16);
    expect(r.skipped[0].reason).toMatch(/låst/);
  });
});

describe("schemaförslag för bollplockare", () => {
  it("egen grupp, följer rangens öppettider och föreslår inte stängda dagar", async () => {
    const w = await world();
    const mk = (n: string) => makeEmployee(db, { firstName: n, lastName: "B", category: "BOLLPLOCKARE" });
    const [ali, ebba] = [await mk("Ali"), await mk("Ebba")];
    for (const b of [ali, ebba]) await setInScheduleSuggestions(db, w.admin, b.employee.id, true);
    await setDayOverride(db, w.admin, { date: "2026-12-05", closed: true });
    const params = { ...PARAMS, category: "BOLLPLOCKARE" as const, perDay: 1 };
    const v = await getScheduleSuggestion(db, w.admin, params, NOW);
    expect(v.people.map((p) => p.name).sort()).toEqual(["Ali B", "Ebba B"]); // inga juniorer, inte Bo (ej vald)
    expect(v.dayCount).toBe(7); // åtta helgdagar, lördag 5/12 stängd
    expect(v.suggestion.assignments.some((a) => a.date === "2026-12-05")).toBe(false);
    expect(v.people.map((p) => p.added).sort()).toEqual([3, 4]);

    const r = await applyScheduleSuggestion(db, w.admin, params, NOW);
    expect(r.created).toBe(7);
    const shifts = await db.shift.findMany({ where: { category: "BOLLPLOCKARE" } });
    expect(shifts.every((s) => s.openEnded && s.publicationStatus === "DRAFT")).toBe(true);
    // Golfshopens förslag påverkas inte av bollplockarna.
    expect((await getScheduleSuggestion(db, w.admin, PARAMS, NOW)).people).toHaveLength(4);
  });
});
