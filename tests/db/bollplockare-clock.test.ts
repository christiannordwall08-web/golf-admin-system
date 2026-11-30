import { beforeEach, describe, expect, it } from "vitest";
import { localToInstant } from "@/domain/time";
import { type Pt, interiorPoint, offsetPoint } from "@/modules/bollplockare/domain/geo";
import { clockIn, clockOut, getMyClockState } from "@/modules/bollplockare/server/clock";
import { getSettings, saveWorkArea, setDayOverride, updateSettings } from "@/modules/bollplockare/server/settings";
import { autoCloseForgottenEntries } from "@/modules/bollplockare/server/forgotten";
import { ForbiddenError } from "@/server/errors";
import { createShift } from "@/server/services/shifts";
import { listMyNotifications } from "@/server/services/notifications";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();

// Fiktivt testområde 400 × 300 m, endast för test.
const SW: Pt = [59.0, 15.0];
const NW = offsetPoint(SW, 300, 0);
const NE = offsetPoint(NW, 400, 90);
const SE = offsetPoint(NE, 300, 180);
const RING = [SW, NW, NE, SE];
const inside = interiorPoint([RING]);
const east = (m: number): Pt => offsetPoint(offsetPoint(SE, 150, 0), m, 90);
const pos = (p: Pt, accuracyM = 8) => ({ kind: "position" as const, lat: p[0], lng: p[1], accuracyM, fixAt: null });
const lost = { kind: "problem" as const, problem: "UNAVAILABLE" as const };

const at = (date: string, time: string, sec = 0) => new Date(localToInstant(date, time).getTime() + sec * 1000);
const D = "2026-11-24";
const SETUP_NOW = new Date("2026-11-20T10:00:00Z");

beforeEach(async () => {
  await resetDb(db);
});

async function world(opts: { area?: boolean; publish?: boolean } = {}) {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const erik = await makeEmployee(db, { firstName: "Erik", lastName: "Andersson", category: "BOLLPLOCKARE" });
  const olle = await makeEmployee(db, { firstName: "Olle", lastName: "Berg", category: "BOLLPLOCKARE" });
  const lisa = await makeEmployee(db, { firstName: "Lisa", lastName: "Golf", category: "GOLFSHOP" });
  if (opts.area !== false) await saveWorkArea(db, admin, { polygons: [RING.map((p) => [...p])], marginMeters: 40, expectedVersion: 0 });
  const r = await createShift(db, admin, { employeeId: erik.employee.id, date: D, from: "11:00", to: "15:00", publish: opts.publish !== false, now: SETUP_NOW });
  if (!r.ok) throw new Error("setup shift");
  const actor = (u: { id: string }) => ({ id: u.id, role: "BOLLPLOCKARE" as const });
  return { admin, adminUser, erik, olle, lisa, shiftId: r.shiftId, eAct: actor(erik.user!), oAct: actor(olle.user!) };
}

describe("passet har ingen fast sluttid: utgår från rangens stängningstid", () => {
  it("admin anger ingen sluttid; passet får tidigaste incheckning 19.40 och är öppet fram till 06.00 nästa morgon", async () => {
    const w = await world();
    const s = await db.shift.findUniqueOrThrow({ where: { id: w.shiftId } });
    expect([s.openEnded, s.category]).toEqual([true, "BOLLPLOCKARE"]);
    expect(s.startsAt).toEqual(at(D, "19:40"));
    expect(s.endsAt).toEqual(at("2026-11-25", "06:00"));
    expect(s.localDate.toISOString().slice(0, 10)).toBe(D);
  });

  it("kan inte schemaläggas en stängd dag", async () => {
    const w = await world();
    await setDayOverride(db, w.admin, { date: "2026-11-27", closed: true });
    const r = await createShift(db, w.admin, { employeeId: w.erik.employee.id, date: "2026-11-27", from: "11:00", to: "15:00", now: SETUP_NOW });
    expect(r).toMatchObject({ ok: false });
  });
});

describe("klocka in: alla villkor kontrolleras på servern", () => {
  it("för tidigt: avvisas med nedräkning och tidigaste incheckning", async () => {
    const w = await world();
    const r = await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:17") });
    expect(r).toMatchObject({ ok: false, code: "TOO_EARLY", secondsUntil: 23 * 60 });
    expect(await db.workTimeEntry.count()).toBe(0);
    const state = await getMyClockState(db, w.eAct, at(D, "19:17"));
    expect(state.availability).toMatchObject({ status: "TOO_EARLY", secondsUntil: 23 * 60 });
    expect(state.shift?.day.closeTime).toBe("20:00");
  });

  it("utan schemalagt pass, med pass någon annan dag, eller opublicerat pass: nekas", async () => {
    const w = await world({ publish: false });
    expect(await clockIn(db, w.oAct, { sample: pos(inside), now: at(D, "19:45") })).toMatchObject({ ok: false, code: "NO_SHIFT" });
    expect(await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:45") })).toMatchObject({ ok: false, code: "NOT_PUBLISHED" });
    expect(await clockIn(db, w.eAct, { sample: pos(inside), now: at("2026-11-23", "19:45") })).toMatchObject({ ok: false, code: "NO_SHIFT" });
  });

  it("inom området: lyckas, registrerar serverns tid, skapar GPS-registrering och notifierar admin", async () => {
    const w = await world();
    const r = await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:45") });
    expect(r).toMatchObject({ ok: true, zone: "INSIDE", startedAt: at(D, "19:45") });
    const entry = await db.workTimeEntry.findFirstOrThrow({ include: { bollplockareSession: { include: { events: true } } } });
    expect([entry.source, entry.status, entry.category, entry.employeeId]).toEqual(["GPS", "PRELIMINARY", "BOLLPLOCKARE", w.erik.employee.id]);
    expect(entry.registeredStartsAt).toEqual(at(D, "19:45"));
    expect(entry.registeredEndsAt).toBeNull();
    expect(entry.workDate.toISOString().slice(0, 10)).toBe(D);
    expect(entry.bollplockareSession?.gpsStatus).toBe("INSIDE");
    expect(entry.bollplockareSession).toMatchObject({ lastLat: null, lastLng: null }); // inga koordinater sparas
    expect(entry.bollplockareSession?.events.map((e) => e.type)).toEqual(["CLOCK_IN"]);
    const n = await listMyNotifications(db, w.adminUser.id);
    expect(n[0]).toMatchObject({ type: "WORK_CLOCKED_IN", title: "Erik Andersson checkade in", linkPath: `/admin/bollplockare/pass/${entry.id}` });
    expect(await db.auditLog.count({ where: { action: "BOLLPLOCKARE_CLOCK_IN" } })).toBe(1);
    expect((await getMyClockState(db, w.eAct, at(D, "19:50"))).active?.workedSeconds).toBe(5 * 60);
  });

  it("inom säkerhetsmarginalen går att klocka in; utanför marginalen och osäker GPS går inte", async () => {
    const w = await world();
    expect(await clockIn(db, w.eAct, { sample: pos(east(80)), now: at(D, "19:45") })).toMatchObject({ ok: false, code: "OUTSIDE_AREA" });
    expect(await clockIn(db, w.eAct, { sample: pos(inside, 300), now: at(D, "19:45") })).toMatchObject({ ok: false, code: "GPS_UNRELIABLE" });
    expect(await clockIn(db, w.eAct, { sample: lost, now: at(D, "19:45") })).toMatchObject({ ok: false, code: "GPS_REQUIRED" });
    expect(await clockIn(db, w.eAct, { sample: { kind: "problem", problem: "DENIED" }, now: at(D, "19:45") })).toMatchObject({ ok: false, code: "GPS_REQUIRED", message: expect.stringContaining("tillåta") });
    expect(await db.workTimeEntry.count()).toBe(0);
    expect(await clockIn(db, w.eAct, { sample: pos(east(25)), now: at(D, "19:45") })).toMatchObject({ ok: true, zone: "MARGIN" });
  });

  it("utan inställt arbetsområde går det inte att klocka in", async () => {
    const w = await world({ area: false });
    expect(await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:45") })).toMatchObject({ ok: false, code: "AREA_NOT_CONFIGURED" });
  });

  it("dubbla incheckningar: andra försöket och två samtidiga flikar ger exakt ETT pass", async () => {
    const w = await world();
    const results = await Promise.all([0, 1, 2, 3].map(() => clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:45") })));
    expect(results.filter((r) => r.ok).length).toBe(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && (r.code === "ALREADY_ACTIVE" || r.code === "CONFLICT"))).toBe(true);
    expect(await db.workTimeEntry.count()).toBe(1);
    expect(await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:50") })).toMatchObject({ ok: false, code: "ALREADY_ACTIVE" });
  });

  it("endast bollplockare: golfshop-personal och admin utan bollplockaranställning nekas", async () => {
    const w = await world();
    await expect(clockIn(db, { id: w.lisa.user!.id, role: "GOLFSHOP" }, { sample: pos(inside), now: at(D, "19:45") })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(clockIn(db, w.admin, { sample: pos(inside), now: at(D, "19:45") })).rejects.toBeInstanceOf(ForbiddenError);
    await db.employee.update({ where: { id: w.erik.employee.id }, data: { status: "INACTIVE" } });
    await expect(clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:45") })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("admin ändrar stängningstid eller marginal", () => {
  it("standardvärdena: 20.00 stängning och 20 min marginal. Ändring uppdaterar passen och notifierar", async () => {
    const w = await world();
    expect(await getSettings(db)).toMatchObject({ defaultCloseTime: "20:00", checkInMarginMinutes: 20 });
    await updateSettings(db, w.admin, { ...(await getSettings(db)), defaultCloseTime: "21:00" }, SETUP_NOW);
    expect((await db.shift.findUniqueOrThrow({ where: { id: w.shiftId } })).startsAt).toEqual(at(D, "20:40"));
    expect(await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:45") })).toMatchObject({ ok: false, code: "TOO_EARLY" });
    expect(await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "20:41") })).toMatchObject({ ok: true });
    const n = await listMyNotifications(db, w.erik.user!.id);
    expect(n.find((x) => x.type === "SHIFT_CHANGED")?.body).toContain("20.40");
  });

  it("marginal 10 minuter: avvikande stängningstid för ett datum och stängd dag fungerar", async () => {
    const w = await world();
    await updateSettings(db, w.admin, { ...(await getSettings(db)), checkInMarginMinutes: 10 }, SETUP_NOW);
    expect((await db.shift.findUniqueOrThrow({ where: { id: w.shiftId } })).startsAt).toEqual(at(D, "19:50"));
    await setDayOverride(db, w.admin, { date: D, closed: false, closeTime: "18:30" }, SETUP_NOW);
    expect((await db.shift.findUniqueOrThrow({ where: { id: w.shiftId } })).startsAt).toEqual(at(D, "18:20"));
    await setDayOverride(db, w.admin, { date: D, closed: true }, SETUP_NOW);
    expect(await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:00") })).toMatchObject({ ok: false, code: "CLOSED_DAY" });
  });

  it("ogiltiga inställningar och obehöriga avvisas", async () => {
    const w = await world();
    await expect(updateSettings(db, w.admin, { ...(await getSettings(db)), defaultCloseTime: "25:00" })).rejects.toThrow();
    await expect(updateSettings(db, w.admin, { ...(await getSettings(db)), checkInMarginMinutes: -5 })).rejects.toThrow();
    await expect(updateSettings(db, w.admin, { ...(await getSettings(db)), maxShiftMinutes: 5 })).rejects.toThrow();
    await expect(updateSettings(db, w.eAct, await getSettings(db))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveWorkArea(db, w.eAct, { polygons: [RING], marginMeters: 40, expectedVersion: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setDayOverride(db, w.eAct, { date: D, closed: true })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

const OUT = pos(east(120)); // 120 m utanför arbetsområdet, utanför marginalen (40 m)

describe("klocka ut: position läses en gång, och den som inte är på plats anger när hen slutade", () => {
  async function active() {
    const w = await world();
    await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:45") });
    return w;
  }

  it("på plats: utcheckningen går igenom direkt, tiden är sluttid minus starttid, och inga koordinater sparas", async () => {
    const w = await active();
    const out = await clockOut(db, w.eAct, { sample: pos(inside), now: at(D, "21:32") });
    expect(out).toMatchObject({ ok: true, totalMinutes: 107, registeredMinutes: 107, needsReview: false, reviewReasons: [] });
    const entry = await db.workTimeEntry.findFirstOrThrow({ include: { bollplockareSession: { include: { events: true } }, shift: true } });
    expect([entry.registeredMinutes, entry.registeredEndsAt]).toEqual([107, at(D, "21:32")]);
    expect(entry.shift.workStatus).toBe("COMPLETED");
    expect(entry.bollplockareSession).toMatchObject({ needsReview: false, lastLat: null, lastLng: null, gpsStatus: "INSIDE" });
    expect(entry.bollplockareSession?.events.map((e) => e.type)).toEqual(["CLOCK_IN", "CLOCK_OUT"]);
    expect((await listMyNotifications(db, w.adminUser.id)).find((n) => n.type === "WORK_CLOCKED_OUT")?.title).toBe("Erik Andersson checkade ut");
    expect(await db.gpsPause.count()).toBe(0); // ingen löpande kontroll: aldrig några pauser
  });

  it("inom säkerhetsmarginalen räknas som på plats", async () => {
    const w = await active();
    expect(await clockOut(db, w.eAct, { sample: pos(east(25)), now: at(D, "21:00") })).toMatchObject({ ok: true, needsReview: false });
  });

  it("utanför området utan uppgifter: avvisas med förklaring, passet förblir pågående och inget ändras", async () => {
    const w = await active();
    const r = await clockOut(db, w.eAct, { sample: OUT, now: at(D, "21:40") });
    expect(r).toMatchObject({ ok: false, code: "END_TIME_REQUIRED", message: expect.stringContaining("Ange när du slutade") });
    expect(r.ok === false && Math.round(r.distanceM ?? 0)).toBeGreaterThan(70);
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredEndsAt).toBeNull();
    expect((await getMyClockState(db, w.eAct, at(D, "21:41"))).active).not.toBeNull();
  });

  it("utanför området med sluttid och förklaring: utcheckad vid angiven tid, märkt för granskning, och admin ser båda tiderna", async () => {
    const w = await active();
    const r = await clockOut(db, w.eAct, { sample: OUT, now: at(D, "23:10"), away: { endedAtTime: "21.15", note: "Glömde checka ut, åkte hem" } });
    expect(r).toMatchObject({ ok: true, registeredMinutes: 90, needsReview: true });
    const entry = await db.workTimeEntry.findFirstOrThrow({ include: { bollplockareSession: { include: { events: true } } } });
    expect(entry.registeredEndsAt).toEqual(at(D, "21:15"));
    expect(entry.status).toBe("PRELIMINARY"); // ingen tid är godkänd
    expect(entry.approvedMinutes).toBeNull();
    const reasons = entry.bollplockareSession!.reviewReasons;
    expect(reasons.some((x) => x.startsWith("Utcheckad utanför området"))).toBe(true);
    expect(reasons.some((x) => x.includes("Förklaring: Glömde checka ut, åkte hem"))).toBe(true);
    expect(reasons.some((x) => x.includes("Angiven sluttid 21.15") && x.includes("utcheckning gjord 23.10"))).toBe(true);
    const ev = entry.bollplockareSession!.events.find((e) => e.type === "CLOCK_OUT");
    expect(ev?.data).toMatchObject({ away: true, claimedEndedAt: at(D, "21:15").toISOString(), pressedAt: at(D, "23:10").toISOString() });
    expect((await listMyNotifications(db, w.adminUser.id)).find((n) => n.type === "WORK_CLOCKED_OUT")).toMatchObject({ title: "Erik Andersson checkade ut utanför området", body: expect.stringContaining("Kräver granskning") });
  });

  it("ogiltig sluttid, framtida tid, tid före incheckning och saknad förklaring nekas", async () => {
    const w = await active();
    const go = (endedAtTime: string, note = "Åkte hem") => clockOut(db, w.eAct, { sample: OUT, now: at(D, "21:40"), away: { endedAtTime, note } });
    expect(await go("kvart över nio")).toMatchObject({ ok: false, code: "INVALID_END_TIME" });
    expect(await go("25.00")).toMatchObject({ ok: false, code: "INVALID_END_TIME" });
    expect(await go("22.30")).toMatchObject({ ok: false, code: "INVALID_END_TIME" }); // framtiden
    expect(await go("19.00")).toMatchObject({ ok: false, code: "INVALID_END_TIME" }); // före incheckningen (19.45)
    expect(await go("21.00", "  ")).toMatchObject({ ok: false, code: "NOTE_REQUIRED" });
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredEndsAt).toBeNull();
  });

  it("sluttid efter midnatt när utcheckningen görs dagen efter, och sluttiden kapas vid längsta pass", async () => {
    const w = await active();
    const r = await clockOut(db, w.eAct, { sample: OUT, now: at("2026-11-25", "08:00"), away: { endedAtTime: "23.50", note: "Åkte hem och glömde" } });
    expect(r).toMatchObject({ ok: true, needsReview: true });
    // 19.45 + 180 min = 22.45: den angivna tiden 23.50 kapas
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredEndsAt).toEqual(at(D, "22:45"));
    expect((await db.bollplockareSession.findFirstOrThrow()).reviewReasons.some((x) => x.includes("kapad vid längsta pass"))).toBe(true);
  });

  it("osäker eller saknad position vid utcheckning kräver samma sak som utanför området, och kan göras om", async () => {
    const w = await active();
    expect(await clockOut(db, w.eAct, { sample: pos(inside, 300), now: at(D, "21:00") })).toMatchObject({ ok: false, code: "END_TIME_REQUIRED", message: expect.stringContaining("försök igen") });
    expect(await clockOut(db, w.eAct, { sample: lost, now: at(D, "21:00") })).toMatchObject({ ok: false, code: "END_TIME_REQUIRED" });
    expect(await clockOut(db, w.eAct, { sample: { kind: "problem", problem: "DENIED" }, now: at(D, "21:00") })).toMatchObject({ ok: false, code: "END_TIME_REQUIRED" });
    // försöker igen ute på rangen med bra position
    expect(await clockOut(db, w.eAct, { sample: pos(inside, 8), now: at(D, "21:02") })).toMatchObject({ ok: true, needsReview: false, registeredMinutes: 77 });
    // med dålig position men angiven tid går det också (märkt)
    await createShift(db, w.admin, { employeeId: w.olle.employee.id, date: D, from: "11:00", to: "15:00", publish: true, now: SETUP_NOW });
    await clockIn(db, w.oAct, { sample: pos(inside), now: at(D, "19:45") });
    expect(await clockOut(db, w.oAct, { sample: lost, now: at(D, "21:00"), away: { endedAtTime: "20:50", note: "Ingen GPS-signal" } })).toMatchObject({ ok: true, needsReview: true });
    expect((await db.bollplockareSession.findFirstOrThrow({ where: { entry: { employeeId: w.olle.employee.id } } })).reviewReasons.some((x) => x.startsWith("Utcheckad utan position"))).toBe(true);
  });

  it("den som är på plats men checkar ut efter längsta pass får aldrig sin tid kapad, men passet märks", async () => {
    const w = await active();
    const r = await clockOut(db, w.eAct, { sample: pos(inside), now: at(D, "23:30") }); // 225 min, längsta pass är 180
    expect(r).toMatchObject({ ok: true, registeredMinutes: 225, needsReview: true });
    expect((await db.bollplockareSession.findFirstOrThrow()).reviewReasons).toContain("Längre än längsta pass");
  });

  it("dubbel utcheckning (även samtidigt från flera flikar) ger ett enda avslut", async () => {
    const w = await active();
    const results = await Promise.all([0, 1, 2, 3].map(() => clockOut(db, w.eAct, { sample: pos(inside), now: at(D, "21:00") })));
    expect(results.filter((r) => r.ok).length).toBe(1);
    expect(await clockOut(db, w.eAct, { sample: pos(inside), now: at(D, "22:00") })).toMatchObject({ ok: false, code: "NOT_ACTIVE" });
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredMinutes).toBe(75);
    expect(await db.gpsEvent.count({ where: { type: "CLOCK_OUT" } })).toBe(1);
  });

  it("efter utcheckning kan man inte checka in igen samma dag", async () => {
    const w = await active();
    await clockOut(db, w.eAct, { sample: pos(inside), now: at(D, "21:00") });
    expect(await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "21:10") })).toMatchObject({ ok: false, code: "ALREADY_DONE" });
    const state = await getMyClockState(db, w.eAct, at(D, "21:10"));
    expect(state.finished).toMatchObject({ registeredMinutes: 75, totalMinutes: 75, needsReview: false });
  });

  it("pass över midnatt: tillhör startdagen, och sidladdning efter midnatt visar fortfarande det pågående passet", async () => {
    const w = await world();
    await updateSettings(db, w.admin, { ...(await getSettings(db)), defaultCloseTime: "23:30" }, SETUP_NOW);
    expect(await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "23:15") })).toMatchObject({ ok: true });
    const after = await getMyClockState(db, w.eAct, at("2026-11-25", "00:20"));
    expect(after.active).toMatchObject({ workedSeconds: 65 * 60 });
    expect(after.shift?.date).toBe(D);
    const out = await clockOut(db, w.eAct, { sample: pos(inside), now: at("2026-11-25", "00:40") });
    expect(out).toMatchObject({ ok: true, registeredMinutes: 85 });
    expect((await db.workTimeEntry.findFirstOrThrow()).workDate.toISOString().slice(0, 10)).toBe(D);
  });

  it("webbläsaren stängs och öppnas igen: tillståndet kommer från servern. Efter påminnelsetiden visas 'fortfarande incheckad'", async () => {
    const w = await active();
    const early = (await getMyClockState(db, w.eAct, at(D, "20:45"))).active!;
    expect([early.workedSeconds, early.overdue]).toEqual([3600, false]);
    const late = (await getMyClockState(db, w.eAct, at(D, "21:46"))).active!; // 121 min efter 19.45, påminnelse efter 120
    expect(late.overdue).toBe(true);
    expect(late.autoCloseAt).toEqual(at(D, "22:45"));
    expect((await getMyClockState(db, w.eAct, at(D, "20:45"))).availability.status).toBe("ALREADY_ACTIVE");
  });

  it("två bollplockare påverkar inte varandras pass", async () => {
    const w = await world();
    await createShift(db, w.admin, { employeeId: w.olle.employee.id, date: D, from: "11:00", to: "15:00", publish: true, now: SETUP_NOW });
    await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:45") });
    await clockIn(db, w.oAct, { sample: pos(inside), now: at(D, "19:46") });
    await clockOut(db, w.eAct, { sample: pos(inside), now: at(D, "20:45") });
    expect((await getMyClockState(db, w.oAct, at(D, "20:46"))).active?.workedSeconds).toBe(60 * 60);
    expect(await db.workTimeEntry.count()).toBe(2);
  });
});

describe("glömd utcheckning: längsta pass stänger passet automatiskt", () => {
  it("efter längsta pass stängs passet vid gränsen (aldrig längre), märks för granskning och båda notifieras; inget godkänns", async () => {
    const w = await world();
    await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:45") });
    expect(await autoCloseForgottenEntries(db, at(D, "22:30"))).toBe(0); // 165 min: inom gränsen
    expect(await autoCloseForgottenEntries(db, at(D, "23:55"))).toBe(1);
    const entry = await db.workTimeEntry.findFirstOrThrow({ include: { bollplockareSession: true } });
    expect(entry.registeredEndsAt).toEqual(at(D, "22:45")); // 19.45 + 180 min, inte 23.55
    expect(entry).toMatchObject({ registeredMinutes: 180, status: "PRELIMINARY", approvedMinutes: null });
    expect(entry.bollplockareSession?.needsReview).toBe(true);
    expect(entry.bollplockareSession?.reviewReasons.some((r) => r.startsWith("Glömd utcheckning"))).toBe(true);
    expect((await listMyNotifications(db, w.erik.user!.id)).some((n) => n.title === "Ditt pass stängdes automatiskt")).toBe(true);
    expect((await listMyNotifications(db, w.adminUser.id)).some((n) => n.title.includes("stängdes automatiskt"))).toBe(true);
    expect(await autoCloseForgottenEntries(db, at(D, "23:59"))).toBe(0); // idempotent
  });

  it("längsta pass är en inställning som admin kan ändra, och glömmer man helt stängs passet när arbetsdygnet är slut", async () => {
    const w = await world();
    await updateSettings(db, w.admin, { ...(await getSettings(db)), maxShiftMinutes: 60 }, SETUP_NOW);
    await clockIn(db, w.eAct, { sample: pos(inside), now: at(D, "19:45") });
    expect(await autoCloseForgottenEntries(db, at(D, "20:46"))).toBe(1);
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredMinutes).toBe(60);
    await expect(updateSettings(db, w.admin, { ...(await getSettings(db)), maxShiftMinutes: 10 })).rejects.toThrow();
  });
});
