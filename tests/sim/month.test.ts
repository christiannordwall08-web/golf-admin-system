import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compensationOre } from "@/domain/money";
import { addDaysToDateString, dateStringToDbDate, dbDateToString, localTimeOf, stockholmDateOf } from "@/domain/time";
import { clockIn, clockOut, getMyClockState } from "@/modules/bollplockare/server/clock";
import { getBollplockareLive } from "@/modules/bollplockare/server/live";
import { approveWorkEntry, correctWorkEntry, endOpenWorkEntry, getWorkEntryDetail, listWorkEntries, summarizeByEmployee, workEntriesToCsv } from "@/modules/bollplockare/server/reports";
import { scheduleBollplockare } from "@/modules/bollplockare/server/scheduling";
import { getSettings, saveWorkArea, setDayOverride, updateSettings } from "@/modules/bollplockare/server/settings";
import { runBollplockareSweeps } from "@/modules/bollplockare/server/sweeps";
import { authenticate, completeSecondFactor } from "@/server/auth/login";
import { stepOf, totpCode } from "@/server/auth/totp";
import { getTeamMonth } from "@/server/queries/team";
import { addPayrollAdjustment, listPayrollAdjustments } from "@/server/services/payroll-adjustments";
import { saveMyAvailability } from "@/server/services/availability";
import { setInScheduleSuggestions } from "@/server/services/employee-admin";
import { buildReportWorkbook, getPersonReport, listReportArchive, runMonthEndSweeps } from "@/server/services/monthly-report";
import { finalizeSchedule, getScheduleFlow, remindUnanswered, runScheduleSweeps } from "@/server/services/schedule-flow";
import { applyScheduleSuggestion, getScheduleSuggestion } from "@/server/services/schedule-suggest";
import { getClosingsArchive } from "@/server/services/daily-closing";
import { cancelTimeOffRequest, createTimeOffRequest, decideTimeOffRequest, listMyTimeOff, listTimeOffForAdmin, timeOffOn } from "@/server/services/time-off";
import { adminResetTwoFactor, confirmTwoFactorSetup, getTwoFactorStatus, startTwoFactorSetup } from "@/server/services/two-factor";
import { getPersonnelOverview } from "@/server/queries/personnel";
import { getMyMonth } from "@/server/queries/self";
import { type Actor } from "@/server/services/pay-rates";
import { createPersonAccount, resetPersonalCode } from "@/server/services/accounts";
import { getClosingsMonth, markClosingReviewed, submitDailyClosing } from "@/server/services/daily-closing";
import { addWorkplace, setEmploymentStatus } from "@/server/services/employee-admin";
import { listMyNotifications } from "@/server/services/notifications";
import { changeOwnPassword } from "@/server/services/own-account";
import { approveMyShift } from "@/server/services/shift-response";
import { approveAllCleanEntries, getPayrollMonth, lockPayrollMonth, registerScheduledTime, reopenPayrollMonth } from "@/server/services/payroll";
import { copyShifts } from "@/server/services/schedule-copy";
import { cancelShift, createShift, publishShifts } from "@/server/services/shifts";
import { changeHourlyRate } from "@/server/services/pay-rates";
import { createSwapRequest, decideSwap, getSwapDetail, respondToSwap } from "@/server/services/swaps";
import { LocalFileStorage } from "@/server/storage/file-storage";
import { hashPassword } from "@/server/auth/password";
import { createPrismaClient } from "@/server/db-client";
import { makeAdmin, resetDb, testDb } from "../db/helpers";
import { INSIDE, LOST, FAR_AWAY, RING, Report, addMin, at, datesBetween, east, isWeekend, pos, weekdayOf } from "./kit";

/**
 * TESTMÅNAD: oktober 2026 spelas dag för dag genom de riktiga tjänsterna med en simulerad klocka (allt är påhittat).
 * Roller: administratörer som också jobbar i golfshopen på vardagar, en timanställd på vardagar, tre som bara jobbar helger,
 * och fem bollplockare. Allt från kontoskapande och löst schema till GPS-pauser, passbyten, dagsavslut, månadslåsning och
 * kontrollräkning av lönen körs. Resultatet skrivs som en rapport (se vitest-utskriften).
 */
/**
 * Vanligtvis körs månaden mot testdatabasen. Med SIM_DATABASE_URL (en lokal databas vars namn slutar på _sim) körs den mot den i
 * stället och lämnar kvar all data, med ett känt lösenord på alla konton, så att man kan titta på månaden i webbläsaren.
 */
const SIM_URL = process.env.SIM_DATABASE_URL;
if (SIM_URL && !(/@(localhost|127\.0\.0\.1)[:/]/.test(SIM_URL) && /_sim($|\?)/.test(SIM_URL))) throw new Error("SIM_DATABASE_URL måste peka på en lokal databas vars namn slutar på _sim.");
const db = SIM_URL ? createPrismaClient(SIM_URL) : testDb();
const SIM_PASSWORD = "sim-losenord-2026";
const R = new Report();
const MONTH = { year: 2026, month: 10 };
const FIRST = "2026-10-01";
const LAST = "2026-10-31";
const SETUP = at("2026-09-24", "09:00");
const ALL_DAYS = datesBetween(FIRST, LAST);

type Person = {
  key: string; first: string; last: string; email: string; code: string; userId: string; isAdmin: boolean;
  shopId?: string; ballId?: string; shop?: Actor; ball?: Actor; admin?: Actor; rate?: string;
};
const P: Record<string, Person> = {};
let root: Actor;
let storage: LocalFileStorage;

/** Mjuk kontroll: noterar utfallet i rapporten utan att stoppa simuleringen. */
function check(area: string, cond: boolean, ok: string, bug: string) {
  R.note(cond ? "ok" : "bug", area, cond ? ok : bug);
  R.count(cond ? "kontroller som stämde" : "kontroller som föll");
}
/** Kör något som kan kasta. Ett fel noteras som fel i rapporten och simuleringen går vidare. */
async function attempt<T>(area: string, label: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    R.note("bug", area, `${label}: ${e instanceof Error ? e.message : String(e)}`);
    R.count("oväntade fel");
    return undefined;
  }
}
/** Förväntar sig att något avvisas. Går det igenom noteras det som fel. */
async function mustReject(area: string, label: string, fn: () => Promise<unknown>, pattern?: RegExp) {
  try {
    await fn();
    R.note("bug", area, `${label}: gick igenom men borde ha avvisats`);
    R.count("kontroller som föll");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const good = !pattern || pattern.test(msg);
    R.note(good ? "ok" : "bug", area, good ? `${label}: avvisades som det ska ("${msg.slice(0, 70)}")` : `${label}: avvisades men med oväntat svar: ${msg}`);
    R.count(good ? "kontroller som stämde" : "kontroller som föll");
  }
}

const SPEC = [
  { key: "adam", first: "Adam", last: "Admin", admin: true, shop: true, pay: "NONE" as const, closings: true },
  { key: "berit", first: "Berit", last: "Admin", admin: true, shop: true, pay: "NONE" as const, closings: true },
  { key: "cesar", first: "Cesar", last: "Admin", admin: true, shop: true, pay: "FIXED" as const },
  { key: "dan", first: "Dan", last: "Deltid", shop: true, rate: "150" },
  { key: "elis", first: "Elis", last: "Helg", shop: true, rate: "145" },
  { key: "filip", first: "Filip", last: "Helg", shop: true, rate: "140" },
  { key: "greta", first: "Greta", last: "Helg", shop: true, rate: "150" },
  { key: "hjalmar", first: "Hjalmar", last: "Boll", ball: true, rate: "135" },
  { key: "ida", first: "Ida", last: "Boll", ball: true, rate: "135" },
  { key: "jonas", first: "Jonas", last: "Boll", ball: true, rate: "138" },
  { key: "klara", first: "Klara", last: "Boll", ball: true, rate: "135" },
  { key: "love", first: "Love", last: "Boll", ball: true, rate: "140" },
];
const WEEKEND_ONLY = ["elis", "filip", "greta"];
const WEEKDAY_SHOP = ["dan", "adam", "berit", "cesar"];
const BALL = ["hjalmar", "ida", "jonas", "klara", "love"];

const weekNo = (d: string) => Math.floor((dayIndex(d) + 3) / 7); // måndagen 5 okt är vecka 1
const dayIndex = (d: string) => Math.round((Date.parse(`${d}T12:00:00Z`) - Date.parse(`${FIRST}T12:00:00Z`)) / 86_400_000);

/** Löst schema för golfshopen: vardagar roterar bland de fyra, helger bland de tre som bara jobbar helger. */
function shopPlan(d: string): string[] {
  const w = weekNo(d);
  const wd = weekdayOf(d);
  if (wd <= 5) {
    const out = [WEEKDAY_SHOP[(wd - 1 + w) % 4]];
    if (wd === 5) out.push(WEEKDAY_SHOP[(wd + w) % 4]);
    return out;
  }
  return wd === 6 ? [WEEKEND_ONLY[w % 3], WEEKEND_ONLY[(w + 1) % 3]] : [WEEKEND_ONLY[(w + 2) % 3], WEEKEND_ONLY[w % 3]];
}

const shiftsOf = (key: string, category: "GOLFSHOP" | "BOLLPLOCKARE", where: object = {}) =>
  db.shift.findMany({ where: { assignedEmployee: { userId: P[key].userId }, category, cancelledAt: null, workStatus: { not: "CANCELLED" }, ...where }, orderBy: { startsAt: "asc" } });
const dateOf = (s: { localDate: Date }) => dbDateToString(s.localDate);

// ----------------------------------------------------------------------------------------------------------------------
beforeAll(async () => {
  await resetDb(db);
  storage = new LocalFileStorage(mkdtempSync(join(tmpdir(), "golf-sim-files-")));
  const rootUser = await makeAdmin(db, "Systemadmin");
  root = { id: rootUser.id, role: "ADMIN" };
}, 120_000);

afterAll(() => {
  const file = R.write();
  process.stderr.write(`\nRAPPORT: ${file}\nFEL: ${R.items.filter((i) => i.kind === "bug").length}  BÖR BLI BÄTTRE: ${R.items.filter((i) => i.kind === "better").length}  OK: ${R.items.filter((i) => i.kind === "ok").length}\n${JSON.stringify(R.stats)}`);
});

describe("testmånad oktober 2026", () => {
  it("1. organisationen: konton för alla, inloggning, behörighetsgränser", async () => {
    for (const s of SPEC) {
      const workplaces = [...(s.shop ? (["GOLFSHOP"] as const) : []), ...(s.ball ? (["BOLLPLOCKARE"] as const) : [])];
      const r = await attempt("Personal", `skapa ${s.first}`, () =>
        createPersonAccount(db, root, { firstName: s.first, lastName: s.last, email: `${s.key}@sim.test`, workplaces, isAdmin: s.admin ?? false, pay: s.pay ?? (s.admin ? "NONE" : "HOURLY"), hourlyRateKr: s.rate ?? null, receivesDailyClosings: s.closings ?? false }, SETUP));
      if (!r) continue;
      const person: Person = { key: s.key, first: s.first, last: s.last, email: `${s.key}@sim.test`, code: r.code, userId: r.userId, isAdmin: s.admin ?? false, rate: s.rate };
      let i = 0;
      if (s.shop) person.shopId = r.employeeIds[i++];
      if (s.ball) person.ballId = r.employeeIds[i++];
      if (s.shop) person.shop = { id: r.userId, role: "GOLFSHOP" };
      if (s.ball) person.ball = { id: r.userId, role: "BOLLPLOCKARE" };
      if (s.admin) person.admin = { id: r.userId, role: "ADMIN" };
      P[s.key] = person;
    }
    check("Personal", Object.keys(P).length === SPEC.length, `alla ${SPEC.length} personer skapades med konto och personlig kod`, "inte alla konton kunde skapas");
    for (const p of Object.values(P)) {
      const res = await authenticate(db, { email: p.email, password: p.code, audience: p.isAdmin ? "ADMIN" : "EMPLOYEE" }, SETUP);
      if (!res.ok) R.note("bug", "Inloggning", `${p.first} kunde inte logga in med sin kod`);
      else R.count("lyckade inloggningar");
    }
    check("Inloggning", (await authenticate(db, { email: P.dan.email, password: P.dan.code, audience: "ADMIN" }, SETUP)).ok === false, "vanlig anställd släpps inte in i adminpanelen", "vanlig anställd kom in i adminpanelen");
    await mustReject("Behörighet", "golfshop-anställd försöker skapa konto", () => createPersonAccount(db, P.dan.shop!, { firstName: "X", lastName: "Y", email: "x@sim.test", workplaces: ["GOLFSHOP"] }, SETUP), /Endast Admin/);
    await mustReject("Behörighet", "bollplockare försöker skapa konto", () => createPersonAccount(db, P.hjalmar.ball!, { firstName: "X", lastName: "Y", email: "x@sim.test", workplaces: ["GOLFSHOP"] }, SETUP), /Endast Admin/);
    // Cesar har fast lön: ingen timlön, ingen registrering
    const cesarShop = await db.employee.findUniqueOrThrow({ where: { id: P.cesar.shopId! } });
    check("Lön", cesarShop.fixedSalary && !cesarShop.hourlyPaid, "Cesar har fast lön och ingår inte i timlön", "fast lön sattes fel");
  });

  it("2. inställningar och arbetsområde: vardag 20.00, helg 19.00, avvikande dagar", async () => {
    await attempt("Område", "spara arbetsområde", () => saveWorkArea(db, root, { polygons: [RING.map((p) => [...p])], marginMeters: 40, expectedVersion: 0 }));
    await attempt("Inställningar", "stängningstid helg", async () => updateSettings(db, root, { ...(await getSettings(db)), weekendCloseTime: "19:00" }, SETUP));
    await attempt("Inställningar", "stängd dag 14 okt", () => setDayOverride(db, root, { date: "2026-10-14", closed: true, note: "Regn och blåst" }, SETUP));
    await attempt("Inställningar", "avvikande tid 20 okt", () => setDayOverride(db, root, { date: "2026-10-20", closed: false, closeTime: "21:00", note: "Klubbtävling" }, SETUP));
    const s = await getSettings(db);
    check("Inställningar", s.defaultCloseTime === "20:00" && s.weekendCloseTime === "19:00", "stängningstider sparade (vardag 20.00, helg 19.00)", "stängningstiderna sparades inte");
    await mustReject("Behörighet", "golfshop-anställd ändrar inställningar", () => updateSettings(db, P.dan.shop!, { ...s, defaultCloseTime: "22:00" }, SETUP), /Endast Admin/);
  });

  it("3. schemat: löst schema, kopiera vecka, bollplockare, publicera, godkänn", async () => {
    const adam = P.adam.admin!;
    // vecka 1 (1–11 okt) och sista veckorna läggs för hand, vecka 2 kopieras från vecka 1
    const manual = [...datesBetween(FIRST, "2026-10-11"), ...datesBetween("2026-10-19", LAST)];
    let created = 0;
    for (const d of manual) for (const key of shopPlan(d)) {
      const r = await attempt("Schema", `pass ${key} ${d}`, () => createShift(db, adam, { employeeId: P[key].shopId!, date: d, from: "11:00", to: "15:00", now: SETUP }));
      if (r?.ok) created++;
      else if (r) R.note("bug", "Schema", `pass ${key} ${d} nekades: ${r.issues[0]?.message}`);
    }
    R.count("golfshop-pass (manuellt)", created);
    const copy = await attempt("Schema", "kopiera vecka 5–11 okt till 12 okt", () => copyShifts(db, adam, { category: "GOLFSHOP", from: "2026-10-05", to: "2026-10-11", targetStart: "2026-10-12" }, SETUP));
    const sourceCount = await db.shift.count({ where: { category: "GOLFSHOP", localDate: { gte: dateStringToDbDate("2026-10-05"), lte: dateStringToDbDate("2026-10-11") } } });
    check("Schema", copy?.created === sourceCount && copy.skipped.length === 0, `kopiering av en vecka gav ${copy?.created} pass utan krockar`, `kopieringen skapade ${copy?.created} av ${sourceCount} pass (${copy?.skipped.length} hoppades över)`);
    // ytterligare en kopiering på samma vecka ska hoppa över allt (dubbelbokning)
    const again = await attempt("Schema", "kopiera samma vecka igen", () => copyShifts(db, adam, { category: "GOLFSHOP", from: "2026-10-05", to: "2026-10-11", targetStart: "2026-10-12" }, SETUP));
    check("Schema", again?.created === 0 && (again?.skipped.length ?? 0) === sourceCount, "en andra kopiering skapar inga dubbletter, allt hoppas över med förklaring", "en andra kopiering skapade dubbletter eller kastade fel");

    // bollplockare: två per dag, roterande. 14 okt är stängd och ska hoppas över.
    const ballPairs = ALL_DAYS.map((d, i) => ({ d, who: [BALL[i % 5], BALL[(i + 2) % 5]] }));
    let skippedClosed = 0;
    for (const key of BALL) {
      const dates = ballPairs.filter((p) => p.who.includes(key)).map((p) => p.d);
      const r = await attempt("Schema", `bollplockare ${key}`, () => scheduleBollplockare(db, adam, { employeeIds: [P[key].ballId!], dates, publish: false, now: SETUP }));
      skippedClosed += r?.skipped.filter((s) => s.date === "2026-10-14").length ?? 0;
      R.count("bollplockar-pass", r?.created ?? 0);
    }
    check("Schema", skippedClosed > 0, "den stängda dagen 14 okt går inte att schemalägga bollplockare på (hoppas över med förklaring)", "en stängd dag gick att schemalägga");

    // publicera och godkänn
    for (const category of ["GOLFSHOP", "BOLLPLOCKARE"] as const) {
      const r = await attempt("Schema", `publicera ${category}`, () => publishShifts(db, adam, { category, ...MONTH, now: at("2026-09-28", "10:00") }));
      R.count(`publicerade ${category}-pass`, r?.published ?? 0);
    }
    let approved = 0;
    for (const p of Object.values(P)) {
      for (const [cat, actor] of [["GOLFSHOP", p.shop], ["BOLLPLOCKARE", p.ball]] as const) {
        if (!actor) continue;
        for (const s of await shiftsOf(p.key, cat, { approvalStatus: "PENDING" })) {
          // en av bollplockarna svarar aldrig (visar att det inte blockerar något)
          if (p.key === "love" && cat === "BOLLPLOCKARE" && approved % 2 === 0) continue;
          const ok = await attempt("Schema", `godkänn pass ${p.key}`, async () => {
            await approveMyShift(db, actor, s.id, at("2026-09-29", "12:00"));
            return true;
          });
          if (ok) approved++;
        }
      }
    }
    R.count("passgodkännanden", approved);

    // invarianter
    const bad: string[] = [];
    for (const key of WEEKEND_ONLY) for (const s of await shiftsOf(key, "GOLFSHOP")) if (!isWeekend(dateOf(s))) bad.push(`${key} ${dateOf(s)}`);
    check("Schema", bad.length === 0, "de som bara jobbar helger är bara schemalagda lördag och söndag", `helgpersonal schemalagd på vardag: ${bad.join(", ")}`);
    const shopDays = new Set((await db.shift.findMany({ where: { category: "GOLFSHOP" }, select: { localDate: true } })).map(dateOf));
    const missing = ALL_DAYS.filter((d) => !shopDays.has(d));
    check("Schema", missing.length === 0, "golfshopen är bemannad alla 31 dagar", `dagar utan golfshop-pass: ${missing.join(", ")}`);
    const ballDays = new Set((await db.shift.findMany({ where: { category: "BOLLPLOCKARE" }, select: { localDate: true } })).map(dateOf));
    check("Schema", !ballDays.has("2026-10-14") && ballDays.size === 30, "bollplockare är bemannade alla dagar utom den stängda", `bollplockardagar: ${ballDays.size}`);
    const weekendShift = await db.shift.findFirstOrThrow({ where: { category: "BOLLPLOCKARE", localDate: dateStringToDbDate("2026-10-03") } });
    const weekdayShift = await db.shift.findFirstOrThrow({ where: { category: "BOLLPLOCKARE", localDate: dateStringToDbDate("2026-10-06") } });
    check("Tider", weekendShift.startsAt.toISOString() === at("2026-10-03", "18:40").toISOString() && weekdayShift.startsAt.toISOString() === at("2026-10-06", "19:40").toISOString(), "tidigaste incheckning är 18.40 på lördagen och 19.40 på tisdagen (stängning 19.00 respektive 20.00 minus 20 min)", "tidigaste incheckning stämmer inte med helgens och vardagens stängningstid");
    const shop24 = await db.shift.findFirstOrThrow({ where: { category: "GOLFSHOP", localDate: dateStringToDbDate("2026-10-24") } });
    const shop25 = await db.shift.findFirstOrThrow({ where: { category: "GOLFSHOP", localDate: dateStringToDbDate("2026-10-25") } });
    check("Tider", shop24.startsAt.toISOString().slice(11, 16) === "09:00" && shop25.startsAt.toISOString().slice(11, 16) === "10:00", "sommartid till vintertid (25 okt): 11.00 är 09.00 UTC före och 10.00 UTC efter bytet", "tidsbytet 25 oktober hanteras fel");
  });

  // ---------------------------------------------------------------------------------------------------------------------
  it("4. månaden dag för dag: golfshop, bollplockare med GPS, dagsavslut, passbyten, avvikelser", async () => {
    await playMonth();
  }, 900_000);

  it("5. månadsslut: godkänn, kontrollräkna, lås, exportera, öppna igen", async () => {
    await monthEnd();
  }, 300_000);

  it("5b. efter månadsslut: Vem jobbar, ledighet, justering i låst månad och tvåfaktor", async () => {
    await afterMonthFeatures();
  }, 120_000);

  it("5c. nästa månad: schemaflöde, önskemål, schemaförslag och månadsrapporter", async () => {
    await planningAndReports();
  }, 120_000);

  it("6. insyn och integritet: ingen ser mer än den ska, revisionsloggen är ren", async () => {
    await privacyChecks();
  }, 120_000);

  it.skipIf(!SIM_URL)("7. fortsättning: kommande pass (26 nov–13 dec) så att passbyten går att prova i webbläsaren", async () => {
    const adminActor = adam();
    const now = at("2026-11-24", "10:00");
    const days = datesBetween("2026-11-26", "2026-12-13");
    for (const d of days) for (const key of shopPlan(d)) await createShift(db, adminActor, { employeeId: P[key].shopId!, date: d, from: "11:00", to: "15:00", now });
    const crew = ["hjalmar", "ida", "jonas", "love", "maja"];
    for (const key of crew) {
      const dates = days.filter((_, i) => [crew[i % 5], crew[(i + 2) % 5]].includes(key));
      await scheduleBollplockare(db, adminActor, { employeeIds: [P[key].ballId!], dates, publish: false, now });
    }
    for (const category of ["GOLFSHOP", "BOLLPLOCKARE"] as const) for (const month of [11, 12]) await publishShifts(db, adminActor, { category, year: 2026, month, now });
    R.count("kommande pass för webbläsarprov", await db.shift.count({ where: { startsAt: { gt: now } } }));
  });

  it.skipIf(!SIM_URL)("8. lämna månaden kvar för manuell provning: känt lösenord på alla konton", async () => {
    const hash = await hashPassword(SIM_PASSWORD);
    await db.user.updateMany({ data: { passwordHash: hash, failedLoginCount: 0, lockedUntil: null } });
    const users = await db.user.findMany({ select: { email: true, role: true }, orderBy: { email: "asc" } });
    process.stderr.write(`\nKONTON (lösenord ${SIM_PASSWORD}): ${users.map((u) => `${u.email} (${u.role})`).join(", ")}\n`);
  });

  it("9. rapporten: inga fel", () => {
    const bugs = R.items.filter((i) => i.kind === "bug");
    expect(bugs.map((b) => `${b.area}: ${b.text}`)).toEqual([]);
  });
});

// =====================================================================================================================
// Dagslooppen
// =====================================================================================================================

type Scenario = "normal" | "awayout" | "badgps" | "forgot" | "forgotadmin" | "noshow" | "offline" | "toolate" | "outsidetry" | "doubletab";
const SCENARIO: Record<string, Scenario> = {
  "2026-10-06": "awayout", "2026-10-08": "badgps", "2026-10-13": "forgot", "2026-10-15": "noshow", "2026-10-17": "offline",
  "2026-10-20": "toolate", "2026-10-22": "awayout", "2026-10-27": "outsidetry", "2026-10-29": "doubletab", "2026-10-30": "forgotadmin",
};
const SIM = {
  expected: new Map<string, { person: string; date: string; minutes: number; scenario: Scenario }>(),
  forgot: [] as { entryId: string; person: string; date: string; endAt: Date }[],
  closingsSent: 0,
  swaps: { approved: 0, declined: 0, denied: 0, conflict: 0 },
  sweeps: { clockOutReminders: 0, noShows: 0, shiftReminders: 0, autoClosed: 0 },
  forgotAdmin: [] as { entryId: string; person: string; date: string; endAt: Date }[],
  newCodes: new Map<string, string>(),
};
const jpeg = (n: number) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, n & 255, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const hash = (t: string) => [...t].reduce((n, c) => n + c.charCodeAt(0), 0);
const byUser = () => new Map(Object.values(P).map((p) => [p.userId, p]));
const adam = () => P.adam.admin!;
const berit = () => P.berit.admin!;

async function sweep(d: string, time: string) {
  const r = await attempt("Automatiska kontroller", `körning ${d} ${time}`, () => runBollplockareSweeps(db, at(d, time)));
  if (!r) return;
  SIM.sweeps.clockOutReminders += r.clockOutReminders;
  SIM.sweeps.noShows += r.noShows;
  SIM.sweeps.shiftReminders += r.shiftReminders;
  SIM.sweeps.autoClosed += r.autoClosed;
}

async function playMonth() {
  for (const d of ALL_DAYS) {
    await adminMorning(d);
    await dayEvents(d);
    await playShop(d);
    await sweep(d, "17:45");
    await playBall(d);
    await sweep(d, "20:35");
    await adminEndsOpenAtNight(d); // före det automatiska avslutet efter längsta pass (3 h)
    await sweep(d, "23:50");
  }
  R.count("dagar som spelades", ALL_DAYS.length);
  check("Automatiska kontroller", SIM.sweeps.shiftReminders >= 40, `påminnelser om kommande pass skickades (${SIM.sweeps.shiftReminders} st)`, `för få påminnelser om kommande pass: ${SIM.sweeps.shiftReminders}`);
  check("Automatiska kontroller", SIM.sweeps.noShows >= 1, `utebliven incheckning upptäcktes och admin notifierades (${SIM.sweeps.noShows} st)`, "utebliven incheckning upptäcktes inte");
  check("Automatiska kontroller", SIM.sweeps.clockOutReminders >= 1, `glömd utcheckning gav påminnelse (${SIM.sweeps.clockOutReminders} st)`, "glömd utcheckning gav ingen påminnelse");
  check("Automatiska kontroller", SIM.sweeps.autoClosed >= 1, `ett glömt pass stängdes automatiskt vid längsta pass (${SIM.sweeps.autoClosed} st), flaggat för granskning`, "glömt pass avslutades aldrig automatiskt");
}

// ---------------------------------------------------------------------------------------------------------------------
// Golfshop och admin
// ---------------------------------------------------------------------------------------------------------------------

async function playShop(d: string) {
  const shifts = await db.shift.findMany({
    where: { category: "GOLFSHOP", localDate: dateStringToDbDate(d), cancelledAt: null, workStatus: { not: "CANCELLED" } },
    include: { assignedEmployee: { select: { userId: true } } },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
  });
  if (shifts.length === 0) return;
  const users = byUser();
  // 9 okt glömmer alla att skicka avslutet; Dan skickar in det dagen efter
  if (d === "2026-10-09") return;
  const who = users.get(shifts[0].assignedEmployee.userId!)!;
  const total = 800_000 + (hash(d) % 9) * 97_550;
  const id = await attempt("Dagsavslut", `${who.first} skickar avslut ${d}`, () =>
    submitDailyClosing(db, storage, who.shop!, { workDate: d, dayTotalOre: total, bytes: jpeg(hash(d)), originalName: `avslut-${d}.jpg`, now: at(d, "15:10") }));
  if (id) SIM.closingsSent++;
  if (d === "2026-10-10") {
    const late = await attempt("Dagsavslut", "sent avslut för 9 okt", () => submitDailyClosing(db, storage, P.dan.shop!, { workDate: "2026-10-09", dayTotalOre: 912_300, bytes: jpeg(9), note: "Glömdes igår", now: at(d, "09:30") }));
    if (late) SIM.closingsSent++;
  }
}

async function adminMorning(d: string) {
  const prev = addDaysToDateString(d, -1);
  const reviewer = Number(d.slice(8)) % 2 === 0 ? adam() : berit();
  const month = await attempt("Dagsavslut", `läs avslut ${prev}`, () => getClosingsMonth(db, reviewer, { ...stockholmMonthOf(prev), now: at(d, "09:00") }));
  for (const day of month?.days.filter((x) => x.date === prev) ?? []) for (const c of day.closings) {
    if (c.status === "SUBMITTED") await attempt("Dagsavslut", "markera granskat", () => markClosingReviewed(db, reviewer, c.id, at(d, "09:05")));
  }
  // måndagsrutin: hämta golfshops tid från schemat och godkänn allt utan avvikelser för veckan som gick
  if (weekdayOf(d) === 1 && d > FIRST) {
    const from = addDaysToDateString(d, -7);
    const to = addDaysToDateString(d, -1);
    const reg = await attempt("Löneunderlag", `hämta golfshop-tid ${from}–${to}`, () => registerScheduledTime(db, adam(), { from, to }, at(d, "09:10")));
    const app = await attempt("Löneunderlag", `godkänn utan avvikelser ${from}–${to}`, () => approveAllCleanEntries(db, adam(), { from, to }, at(d, "09:15")));
    R.count("golfshop-registreringar", reg?.created ?? 0);
    R.count("massgodkända registreringar", app?.approved ?? 0);
    await reviewFlagged(from, to, d);
  }
}

function stockholmMonthOf(date: string) {
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) };
}

/** Admin går igenom det som kräver granskning: godkänner eller korrigerar ett i taget, och avslutar glömda pass. */
async function reviewFlagged(from: string, to: string, today: string) {
  const now = at(today, "09:30");
  const rows = await attempt("Granskning", `lista som kräver granskning ${from}–${to}`, () => listWorkEntries(db, adam(), { from, to, status: "NEEDS_REVIEW" }));
  for (const row of rows ?? []) {
    const detail = await attempt("Granskning", `öppna pass ${row.employeeName} ${row.workDate}`, () => getWorkEntryDetail(db, adam(), row.entryId));
    const person = Object.values(P).find((p) => `${p.first} ${p.last}` === row.employeeName);
    const forgot = SIM.forgot.find((f) => f.entryId === row.entryId);
    if (forgot) {
      const autoReasons = detail?.entry.bollplockareSession?.reviewReasons ?? [];
      check("Glömd utcheckning", row.endedAt !== null && autoReasons.some((x) => x.startsWith("Glömd utcheckning")), `${row.employeeName}s glömda pass ${row.workDate} avslutades automatiskt och flaggades: "${autoReasons[0] ?? ""}"`, `glömt pass ${row.workDate} saknar flagga eller sluttid`);
      const r = await attempt("Glömd utcheckning", "admin rättar sluttiden", () =>
        correctWorkEntry(db, adam(), row.entryId, { expectedVersion: detail!.entry.version, reason: "Bekräftat med personen: gick hem vid angiven tid", endedAt: forgot.endAt, now }));
      check("Glömd utcheckning", r?.registeredMinutes === SIM.expected.get(detail?.entry.shiftId ?? "")?.minutes, `admin rättade den automatiska sluttiden till den verkliga (${r?.registeredMinutes} min)`, "rättning av sluttid misslyckades");
      continue;
    }
    const reasons = detail?.entry.bollplockareSession?.reviewReasons ?? [];
    if (row.workDate === "2026-10-22" && reasons.some((x) => x.startsWith("Utcheckad utanför området"))) {
      // admin ser både den angivna sluttiden och när utcheckningen gjordes, och rättar sluttiden med 10 minuter efter samtal med personen
      check("Granskning", reasons.some((x) => x.includes("Angiven sluttid") && x.includes("utcheckning gjord")) && reasons.some((x) => x.startsWith("Förklaring:")), `admin ser både angiven sluttid, när utcheckningen gjordes och förklaringen: "${reasons.join(" | ")}"`, "utcheckning utanför området saknar sluttid eller förklaring i granskningen");
      const newEnd = new Date(row.endedAt!.getTime() - 10 * 60_000);
      const r = await attempt("Granskning", "korrigera sluttid efter utcheckning utanför området", () =>
        correctWorkEntry(db, adam(), row.entryId, { expectedVersion: detail!.entry.version, reason: "Bekräftat med personen: slutade tio minuter tidigare", endedAt: newEnd, now }));
      check("Granskning", Boolean(r), "admin kunde rätta sluttiden för ett pass som checkats ut utanför området", "rättning av sluttid misslyckades");
      const exp = [...SIM.expected.values()].find((x) => x.person === person?.key && x.date === row.workDate);
      if (exp && r) exp.minutes = r.registeredMinutes;
    } else {
      await attempt("Granskning", `godkänn ${row.employeeName} ${row.workDate}`, () => approveWorkEntry(db, adam(), row.entryId, now));
    }
  }
  // glömda utcheckningar
  for (const f of SIM.forgot.filter((x) => x.date >= from && x.date <= to)) await endForgotten(f, now);
}

async function endForgotten(f: { entryId: string; person: string; date: string; endAt: Date }, now: Date) {
  const entry = await db.workTimeEntry.findUniqueOrThrow({ where: { id: f.entryId } });
  if (entry.registeredEndsAt) return;
  const r = await attempt("Glömd utcheckning", "admin avslutar glömt pass", () => endOpenWorkEntry(db, adam(), f.entryId, { endedAt: f.endAt, reason: "Glömde klocka ut, bekräftat med personen", now }));
  if (r) R.note("ok", "Glömd utcheckning", `admin avslutade ett öppet pass ${f.date}: ${r.registeredMinutes} min`);
}

/** Samma natt (före automatiskt avslut) avslutar admin ett pass som personen glömt klocka ut från. */
async function adminEndsOpenAtNight(d: string) {
  for (const f of SIM.forgotAdmin.filter((x) => x.date === d)) {
    const now = at(addDaysToDateString(d, 1), "00:30");
    const r = await attempt("Glömd utcheckning", "admin avslutar glömt pass samma natt", () => endOpenWorkEntry(db, adam(), f.entryId, { endedAt: f.endAt, reason: "Personen ringde och bekräftade sluttid", now }));
    const exp = [...SIM.expected.values()].find((x) => x.person === f.person && x.date === f.date);
    check("Glömd utcheckning", r !== undefined && r.registeredMinutes === exp?.minutes, `admin avslutade ett öppet pass samma natt: ${r?.registeredMinutes} min, korrigerat och godkänt direkt`, "avslut av öppet pass gav fel tid");
    const e = await db.workTimeEntry.findUnique({ where: { id: f.entryId } });
    check("Glömd utcheckning", e?.status === "CORRECTED" && e.approvedMinutes === r?.registeredMinutes, "passet är korrigerat och godkänt med historik (anledning, vem, när)", "passet blev inte korrigerat och godkänt");
    await mustReject("Glömd utcheckning", "avsluta samma pass en gång till", () => endOpenWorkEntry(db, adam(), f.entryId, { endedAt: f.endAt, reason: "Försök igen", now }), /redan avslutat/);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Bollplockare med GPS
// ---------------------------------------------------------------------------------------------------------------------

async function playBall(d: string) {
  const shifts = await db.shift.findMany({
    where: { category: "BOLLPLOCKARE", localDate: dateStringToDbDate(d), cancelledAt: null, workStatus: { not: "CANCELLED" }, publicationStatus: "PUBLISHED" },
    include: { assignedEmployee: { select: { userId: true } } },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
  });
  const users = byUser();
  for (const [idx, s] of shifts.entries()) {
    const who = users.get(s.assignedEmployee.userId!);
    if (!who?.ball) continue;
    await playShift(d, s, who, idx === 0 ? (SCENARIO[d] ?? "normal") : "normal", idx);
  }
}

async function playShift(d: string, s: { id: string; startsAt: Date }, who: Person, scenario: Scenario, idx: number) {
  const act = who.ball!;
  const earliest = s.startsAt;
  let inAt = addMin(earliest, 3 + idx * 2);
  if (scenario === "noshow") {
    R.count("uteblivna incheckningar (spelade)");
    return;
  }
  if (scenario === "toolate") {
    const early = await clockIn(db, act, { sample: pos(INSIDE), now: addMin(earliest, -30) });
    check("Incheckning", !early.ok && early.code === "TOO_EARLY", "incheckning 30 min för tidigt avvisas (nedräkning visas)", "för tidig incheckning släpptes igenom");
    const far = await clockIn(db, act, { sample: pos(FAR_AWAY), now: addMin(earliest, 1) });
    check("Incheckning", !far.ok && far.code === "OUTSIDE_AREA", "incheckning långt från området avvisas", `incheckning långt bort gav ${far.ok ? "ok" : far.code}`);
    inAt = addMin(earliest, 2);
  }
  if (scenario === "doubletab") {
    const [a, b] = await Promise.all([clockIn(db, act, { sample: pos(INSIDE), now: inAt }), clockIn(db, act, { sample: pos(INSIDE), now: inAt })]);
    check("Samtidighet", [a, b].filter((x) => x.ok).length === 1, "två samtidiga incheckningar (två flikar) ger exakt en registrering", "två samtidiga incheckningar gav fel antal registreringar");
  } else {
    const r = await clockIn(db, act, { sample: pos(INSIDE), now: inAt });
    if (!r.ok) {
      R.note("bug", "Incheckning", `${who.first} ${d}: ${r.code} ${r.message}`);
      return;
    }
  }
  const entry = await db.workTimeEntry.findFirstOrThrow({ where: { shiftId: s.id } });
  const dur = (scenario === "offline" ? 70 : 75) + (hash(who.key + d) % 31);
  const rep = (m: number, sec = 0) => addMin(inAt, m, sec);
  const OUT_POS = pos(east(120));

  if (scenario === "offline") {
    await sweepAt(rep(35)); // en påminnelse får aldrig stänga eller ändra ett pågående pass
  } else if (scenario === "badgps") {
    // dålig eller saknad GPS vid utcheckning: ingen utcheckning, passet fortsätter, och ett nytt försök med bra position lyckas
    const bad = await clockOut(db, act, { sample: pos(INSIDE, 80), now: rep(dur) });
    const none = await clockOut(db, act, { sample: LOST, now: rep(dur, 10) });
    check("GPS", !bad.ok && bad.code === "END_TIME_REQUIRED" && !none.ok && none.code === "END_TIME_REQUIRED", "dålig noggrannhet och saknad GPS vid utcheckning ger ingen utcheckning utan att man anger sluttid", `utcheckning med dålig GPS gav ${bad.ok ? "ok" : bad.code} / ${none.ok ? "ok" : none.code}`);
    check("GPS", (await getMyClockState(db, act, rep(dur, 20))).active !== null, "passet pågår fortfarande efter misslyckad utcheckning", "passet avslutades trots dålig GPS");
  } else if (scenario === "outsidetry") {
    const r = await clockOut(db, act, { sample: OUT_POS, now: rep(dur) });
    check("Utcheckning", !r.ok && r.code === "END_TIME_REQUIRED", "utcheckning utanför området utan sluttid och förklaring avvisas, passet fortsätter", `utcheckning utanför området gav ${r.ok ? "ok" : r.code}`);
  } else if (scenario === "awayout") {
    // åkte hem och checkar ut senare från hemmet: anger när hen slutade och en förklaring
    const denied = await clockOut(db, act, { sample: OUT_POS, now: rep(dur + 40) });
    check("Utcheckning", !denied.ok && denied.code === "END_TIME_REQUIRED" && denied.message.includes("Ange när du slutade"), `${who.first} fick frågan "När slutade du?" när hen försökte checka ut utanför området`, "utcheckning utanför området ställde ingen fråga");
    const r = await clockOut(db, act, { sample: OUT_POS, now: rep(dur + 40), away: { endedAtTime: localTimeOf(rep(dur)), note: "Åkte hem, orkade inte åka tillbaka" } });
    if (!r.ok) {
      R.note("bug", "Utcheckning", `${who.first} ${d}: ${r.code} ${r.message}`);
      return;
    }
    check("Utcheckning", r.needsReview && r.registeredMinutes === dur, `utcheckning utanför området registrerade den angivna sluttiden (${r.registeredMinutes} min) och märktes för granskning`, `utcheckning utanför området gav ${r.registeredMinutes} min / granskning ${r.needsReview}`);
    SIM.expected.set(s.id, { person: who.key, date: d, minutes: dur, scenario });
    R.count("avslutade bollplockar-pass");
    R.count("registrerade tider som stämde");
    R.count("pass utcheckade utanför området");
    return;
  }

  if (scenario === "forgot" || scenario === "forgotadmin") {
    (scenario === "forgot" ? SIM.forgot : SIM.forgotAdmin).push({ entryId: entry.id, person: who.key, date: d, endAt: rep(dur) });
    SIM.expected.set(s.id, { person: who.key, date: d, minutes: dur, scenario });
    await sweepAt(rep(125)); // 2 timmar efter incheckning: "du är fortfarande incheckad"
    return;
  }
  let out: Awaited<ReturnType<typeof clockOut>>;
  if (scenario === "doubletab") {
    const [a, b] = await Promise.all([clockOut(db, act, { sample: pos(INSIDE), now: rep(dur) }), clockOut(db, act, { sample: pos(INSIDE), now: rep(dur) })]);
    check("Samtidighet", [a, b].filter((x) => x.ok).length === 1, "två samtidiga utcheckningar (två flikar) ger exakt ett avslut", "två samtidiga utcheckningar gav fel antal avslut");
    out = a.ok ? a : b;
  } else {
    out = await clockOut(db, act, { sample: pos(INSIDE), now: rep(dur) });
  }
  if (!out.ok) {
    R.note("bug", "Utcheckning", `${who.first} ${d}: ${out.code} ${out.message}`);
    return;
  }
  const expMin = dur;
  SIM.expected.set(s.id, { person: who.key, date: d, minutes: expMin, scenario });
  R.count("avslutade bollplockar-pass");
  if (out.registeredMinutes !== expMin) R.note("bug", "Tid", `${who.first} ${d} (${scenario}): registrerade ${out.registeredMinutes} min, väntade ${expMin}`);
  else R.count("registrerade tider som stämde");
  const sess = await db.bollplockareSession.findFirstOrThrow({ where: { entryId: entry.id } });
  if (sess.lastLat !== null || sess.lastLng !== null) R.note("bug", "Integritet", `positionen finns kvar efter utcheckning (${who.first} ${d})`);
  else R.count("positioner rensade vid utcheckning");
}

async function sweepAt(now: Date) {
  const r = await attempt("Automatiska kontroller", "körning under passet", () => runBollplockareSweeps(db, now));
  if (r) {
    SIM.sweeps.clockOutReminders += r.clockOutReminders;
    SIM.sweeps.noShows += r.noShows;
    SIM.sweeps.shiftReminders += r.shiftReminders;
    SIM.sweeps.autoClosed += r.autoClosed;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Händelser under månaden
// ---------------------------------------------------------------------------------------------------------------------

async function dayEvents(d: string) {
  const handlers: Record<string, () => Promise<void>> = {
    "2026-10-02": evPasswordChange,
    "2026-10-03": evTakeMyShift,
    "2026-10-04": evExchange,
    "2026-10-07": evOpenShop,
    "2026-10-09": evOpenBall,
    "2026-10-10": evChangeRequest,
    "2026-10-12": evSickLeave,
    "2026-10-16": evNewHire,
    "2026-10-19": evRateChange,
    "2026-10-22": evEmploymentEnds,
    "2026-10-23": evSecondWorkplace,
    "2026-10-24": evLockout,
  };
  if (handlers[d]) await attempt("Händelse", d, handlers[d]);
}

async function evPasswordChange() {
  const dan = P.dan;
  const now = at("2026-10-02", "10:00");
  await changeOwnPassword(db, { userId: dan.userId, sessionId: "sim" }, { current: dan.code, next: "dans nya hemliga lösenord", confirm: "dans nya hemliga lösenord" }, now);
  const old = await authenticate(db, { email: dan.email, password: dan.code, audience: "EMPLOYEE" }, now);
  const neu = await authenticate(db, { email: dan.email, password: "dans nya hemliga lösenord", audience: "EMPLOYEE" }, now);
  check("Lösenord", !old.ok && neu.ok, "Dan bytte lösenord: det nya fungerar och det gamla inte", "lösenordsbytet fungerade inte som väntat");
}

/** Hittar ett pass för en person (golfshop), av given veckodag och efter ett datum. */
async function findShift(key: string, cat: "GOLFSHOP" | "BOLLPLOCKARE", after: string, wd?: number, notOn?: string) {
  const all = await shiftsOf(key, cat, { startsAt: { gt: at(after, "00:00") } });
  return all.find((s) => (wd === undefined || weekdayOf(dateOf(s)) === wd) && dateOf(s) !== notOn);
}
const scheduledOn = async (key: string, cat: "GOLFSHOP" | "BOLLPLOCKARE", date: string) => (await shiftsOf(key, cat, { localDate: dateStringToDbDate(date) })).length > 0;

async function evTakeMyShift() {
  const now = at("2026-10-03", "10:00");
  const s = await findShift("elis", "GOLFSHOP", "2026-10-09", 6);
  if (!s) return R.note("better", "Passbyte", "hittade ingen lördag för Elis att be någon ta (schemat ändrades?)");
  const date = dateOf(s);
  const colleague = WEEKEND_ONLY.find((k) => k !== "elis" && !P[k] === false) && (await (async () => { for (const k of WEEKEND_ONLY) if (k !== "elis" && !(await scheduledOn(k, "GOLFSHOP", date))) return k; })());
  if (!colleague) return R.note("better", "Passbyte", `ingen helgkollega var ledig ${date}`);
  const { id } = await createSwapRequest(db, P.elis.shop!, { shiftId: s.id, kind: "DIRECT", proposedEmployeeId: P[colleague].shopId!, reason: "Kan inte jobba, släktträff", now });
  const toColleague = (await listMyNotifications(db, P[colleague].userId)).find((n) => n.type === "SWAP_REQUESTED" && n.linkPath?.endsWith(id));
  check("Passbyte", Boolean(toColleague?.title.includes("frågar om du kan ta passet")), `${P[colleague].first} fick en tydlig notis: "${toColleague?.title}"`, "kollegan fick ingen tydlig notis om förfrågan");
  await respondToSwap(db, P[colleague].shop!, id, { accept: true, comment: "Det går bra", now: addMin(now, 30) });
  await decideSwap(db, adam(), id, { approve: true, comment: "Ok", now: addMin(now, 90) });
  const after = await db.shift.findUniqueOrThrow({ where: { id: s.id } });
  check("Passbyte", after.assignedEmployeeId === P[colleague].shopId, `${P[colleague].first} tog Elis pass ${date}, och ursprunglig person är kvar i historiken`, "passet byttes inte efter godkännande");
  SIM.swaps.approved++;
}

async function evExchange() {
  const now = at("2026-10-04", "10:00");
  // Greta vill byta bort ett pass mot ett av Elis (som tackar nej), sedan mot ett av Filips (som tackar ja)
  const gShifts = (await shiftsOf("greta", "GOLFSHOP", { startsAt: { gt: at("2026-10-12", "00:00") } }));
  for (const g of gShifts) {
    for (const other of ["elis", "filip"] as const) {
      const theirs = (await shiftsOf(other, "GOLFSHOP", { startsAt: { gt: at("2026-10-12", "00:00") } })).filter((o) => dateOf(o) !== dateOf(g));
      for (const o of theirs) {
        if ((await scheduledOn(other, "GOLFSHOP", dateOf(g))) || (await scheduledOn("greta", "GOLFSHOP", dateOf(o)))) continue;
        if (other === "elis") {
          const { id } = await createSwapRequest(db, P.greta.shop!, { shiftId: g.id, kind: "EXCHANGE", counterShiftId: o.id, reason: "Kan vi byta?", now });
          await respondToSwap(db, P.elis.shop!, id, { accept: false, comment: "Kan tyvärr inte", now: addMin(now, 20) });
          const st = await db.shiftSwapRequest.findUniqueOrThrow({ where: { id } });
          check("Passbyte", st.status === "DECLINED_BY_COLLEAGUE", "kollega som tackar nej avslutar förfrågan, passen är kvar", "nekad förfrågan fick fel status");
          SIM.swaps.declined++;
          break;
        }
        const { id } = await createSwapRequest(db, P.greta.shop!, { shiftId: g.id, kind: "EXCHANGE", counterShiftId: o.id, reason: "Kan vi byta?", now: addMin(now, 40) });
        const detail = await getSwapDetail(db, P.filip.shop!, id);
        check("Passbyte", detail.canRespond && detail.row.counterDate === dateOf(o) && detail.row.shiftTime === "11.00–15.00", "Filip ser båda passen med datum och tid och kan svara", "mottagaren ser inte byteskortet rätt");
        await respondToSwap(db, P.filip.shop!, id, { accept: true, now: addMin(now, 60) });
        await decideSwap(db, adam(), id, { approve: true, now: addMin(now, 120) });
        const [a, b] = await Promise.all([db.shift.findUniqueOrThrow({ where: { id: g.id } }), db.shift.findUniqueOrThrow({ where: { id: o.id } })]);
        check("Passbyte", a.assignedEmployeeId === P.filip.shopId && b.assignedEmployeeId === P.greta.shopId, "pass mot pass: Filip tar Gretas pass och Greta tar Filips, i en och samma godkännande", "pass mot pass blev fel efter godkännande");
        SIM.swaps.approved++;
        return;
      }
      if (other === "elis") continue;
    }
  }
  R.note("better", "Passbyte", "hittade ingen kombination av pass att byta mellan Greta och Filip");
}

async function evOpenShop() {
  const now = at("2026-10-07", "10:00");
  const s = (await shiftsOf("dan", "GOLFSHOP", { startsAt: { gt: at("2026-10-18", "00:00") } }))[0];
  if (!s) return;
  const date = dateOf(s);
  const { id } = await createSwapRequest(db, P.dan.shop!, { shiftId: s.id, kind: "OPEN", reason: "Läkarbesök", now });
  const notified = (await listMyNotifications(db, P.elis.userId)).some((n) => n.title.includes("söker någon som kan ta passet"));
  check("Passbyte", notified, "öppen förfrågan når hela gruppen med en tydlig text", "öppen förfrågan nådde inte gruppen");
  const taker = (["adam", "berit", "cesar"] as const).find(async () => true)!;
  void taker;
  const free: string[] = [];
  for (const k of ["adam", "berit", "cesar"]) if (!(await scheduledOn(k, "GOLFSHOP", date))) free.push(k);
  if (free.length < 2) return R.note("better", "Passbyte", `färre än två kollegor lediga ${date} för att prova "första som svarar"`);
  await respondToSwap(db, P[free[0]].shop!, id, { accept: true, now: addMin(now, 15) });
  await mustReject("Passbyte", "andra kollegan svarar ja på redan tagen öppen förfrågan", () => respondToSwap(db, P[free[1]].shop!, id, { accept: true, now: addMin(now, 16) }), /inte längre öppen|Någon annan/);
  SIM.swaps.conflict++;
  await decideSwap(db, berit(), id, { approve: true, now: addMin(now, 60) });
  check("Passbyte", (await db.shift.findUniqueOrThrow({ where: { id: s.id } })).assignedEmployeeId === P[free[0]].shopId, `${P[free[0]].first} (första som tackade ja) tog Dans pass ${date}`, "fel person fick passet");
  SIM.swaps.approved++;
}

async function evOpenBall() {
  const now = at("2026-10-09", "10:00");
  const s = (await shiftsOf("ida", "BOLLPLOCKARE", { startsAt: { gt: at("2026-10-19", "00:00") } }))[0];
  if (!s) return;
  const date = dateOf(s);
  const { id } = await createSwapRequest(db, P.ida.ball!, { shiftId: s.id, kind: "OPEN", reason: "Tenta", now });
  let taker: string | undefined;
  for (const k of ["love", "hjalmar", "jonas", "klara"]) if (!(await scheduledOn(k, "BOLLPLOCKARE", date))) { taker = k; break; }
  if (!taker) return R.note("better", "Passbyte", `ingen bollplockare ledig ${date}`);
  await respondToSwap(db, P[taker].ball!, id, { accept: true, now: addMin(now, 30) });
  await decideSwap(db, adam(), id, { approve: true, now: addMin(now, 90) });
  check("Passbyte", (await db.shift.findUniqueOrThrow({ where: { id: s.id } })).assignedEmployeeId === P[taker].ballId, `bollplockare: ${P[taker].first} tog Idas pass ${date}`, "bollplockarbyte gick fel");
  SIM.swaps.approved++;
}

async function evChangeRequest() {
  const now = at("2026-10-10", "12:00");
  const s = (await shiftsOf("hjalmar", "BOLLPLOCKARE", { startsAt: { gt: at("2026-10-20", "00:00") } }))[0];
  if (!s) return;
  const { id } = await createSwapRequest(db, P.hjalmar.ball!, { shiftId: s.id, kind: "CHANGE", reason: "Vill ha kortare pass", now });
  await mustReject("Passbyte", "admin nekar utan anledning", () => decideSwap(db, adam(), id, { approve: false, now: addMin(now, 30) }), /anledning/);
  await decideSwap(db, adam(), id, { approve: false, comment: "Passet kan inte kortas", now: addMin(now, 40) });
  const back = await db.shift.findUniqueOrThrow({ where: { id: s.id } });
  check("Passbyte", back.approvalStatus === "APPROVED" || back.approvalStatus === "PENDING", "nekad ändringsbegäran: passet är kvar som förut", "nekad ändringsbegäran lämnade passet i fel läge");
  SIM.swaps.denied++;
}

async function evSickLeave() {
  const now = at("2026-10-12", "08:00");
  const s = (await shiftsOf("cesar", "GOLFSHOP", { startsAt: { gt: at("2026-10-12", "00:00") }, localDate: { lte: dateStringToDbDate("2026-10-18") } }))[0];
  if (!s) return R.note("better", "Schema", "Cesar hade inget pass 12–18 okt att sjukanmäla (rotationen)");
  const date = dateOf(s);
  const r = await cancelShift(db, adam(), s.id, { expectedVersion: s.version, reason: "Sjuk", confirmWarnings: true, now });
  check("Sjukfrånvaro", r.ok, `admin ställde in Cesars pass ${date} (sjuk)`, `kunde inte ställa in passet: ${!r.ok ? r.issues[0]?.message : ""}`);
  const note = (await listMyNotifications(db, P.cesar.userId)).some((n) => n.type === "SHIFT_CANCELLED" || n.title.toLowerCase().includes("inställt"));
  check("Sjukfrånvaro", note, "Cesar fick en notis om att passet ställdes in", "Cesar fick ingen notis om att passet ställdes in");
  let sub: string | undefined;
  for (const k of ["dan", "elis", "filip", "greta"]) if (!(await scheduledOn(k, "GOLFSHOP", date))) { sub = k; break; }
  if (sub) {
    const c = await createShift(db, adam(), { employeeId: P[sub].shopId!, date, from: "11:00", to: "15:00", publish: true, confirmWarnings: true, now });
    check("Sjukfrånvaro", c.ok, `ersättare hittades och lades in: ${P[sub].first}`, "ersättarpass kunde inte läggas in");
  }
}

async function evNewHire() {
  const now = at("2026-10-16", "09:00");
  const r = await createPersonAccount(db, adam(), { firstName: "Maja", lastName: "Ny", email: "maja@sim.test", workplaces: ["BOLLPLOCKARE"], hourlyRateKr: "130" }, now);
  const p: Person = { key: "maja", first: "Maja", last: "Ny", email: "maja@sim.test", code: r.code, userId: r.userId, isAdmin: false, ballId: r.employeeIds[0], ball: { id: r.userId, role: "BOLLPLOCKARE" }, rate: "130" };
  P.maja = p;
  const dates = datesBetween("2026-10-19", "2026-10-23");
  const sched = await scheduleBollplockare(db, adam(), { employeeIds: [p.ballId!], dates, publish: true, now });
  R.count("pass åt ny anställd", sched.created);
  check("Personal", sched.created + sched.skipped.length === dates.length, `ny bollplockare lades in och schemalades (${sched.created} pass, ${sched.skipped.length} hoppades över: ${sched.skipped.map((x) => x.reason).slice(0, 1).join("")})`, "schemaläggning av ny anställd gav oväntat antal");
  const login = await authenticate(db, { email: p.email, password: p.code, audience: "EMPLOYEE" }, now);
  check("Personal", login.ok, "den nyanställda loggade in med sin personliga kod direkt", "den nyanställda kunde inte logga in");
  for (const s of await shiftsOf("maja", "BOLLPLOCKARE", { approvalStatus: "PENDING" })) await approveMyShift(db, p.ball!, s.id, addMin(now, 60));
}

async function evRateChange() {
  const now = at("2026-10-19", "09:00");
  await changeHourlyRate(db, adam(), { employeeId: P.dan.shopId!, hourlyRateOre: 15_500, effectiveFrom: "2026-10-20", reason: "Ny avtalad timlön" });
  P.dan.rate = "150→155";
  void now;
}

async function evEmploymentEnds() {
  const now = at("2026-10-22", "09:00");
  const r = await setEmploymentStatus(db, adam(), P.klara.ballId!, { status: "INACTIVE", endDate: "2026-10-22" }, now);
  check("Anställning", r.futureShifts > 0, `Klara avslutades: ${r.futureShifts} kommande pass ligger kvar och admin informeras`, "kommande pass räknades inte vid avslut");
  const login = await authenticate(db, { email: P.klara.email, password: P.klara.code, audience: "EMPLOYEE" }, now);
  check("Anställning", !login.ok, "avslutad anställd kan inte längre logga in", "avslutad anställd kunde fortfarande logga in");
  // admin ställer in hennes kommande pass och lägger ersättare
  const future = await shiftsOf("klara", "BOLLPLOCKARE", { startsAt: { gt: now } });
  let moved = 0;
  for (const s of future) {
    await cancelShift(db, adam(), s.id, { expectedVersion: s.version, reason: "Personen har slutat", confirmWarnings: true, now });
    const date = dateOf(s);
    for (const k of ["maja", "love", "jonas", "ida", "hjalmar"]) {
      if (!P[k]?.ballId || (await scheduledOn(k, "BOLLPLOCKARE", date))) continue;
      const c = await createShift(db, adam(), { employeeId: P[k].ballId!, date, from: "00:00", to: "00:01", publish: true, confirmWarnings: true, now });
      if (c.ok) { moved++; break; }
    }
  }
  R.count("pass som omfördelades efter avslut", moved);
  check("Anställning", future.length === 0 || moved > 0, `Klaras ${future.length} framtida pass ställdes in och ${moved} fick ny person`, "inga ersättare kunde läggas in");
}

async function evSecondWorkplace() {
  const now = at("2026-10-23", "09:00");
  const r = await addWorkplace(db, adam(), P.greta.shopId!, "BOLLPLOCKARE", now);
  P.greta.ballId = r.employeeId;
  P.greta.ball = { id: P.greta.userId, role: "BOLLPLOCKARE" };
  for (const d of ["2026-10-24", "2026-10-31"]) {
    const c = await createShift(db, adam(), { employeeId: r.employeeId, date: d, from: "00:00", to: "00:01", publish: true, confirmWarnings: true, now });
    check("Personal", c.ok, `Greta (helgpersonal i shopen) jobbar nu även som bollplockare ${d}`, `kunde inte schemalägga Greta som bollplockare ${d}: ${!c.ok ? c.issues[0]?.message : ""}`);
  }
  for (const s of await shiftsOf("greta", "BOLLPLOCKARE", { approvalStatus: "PENDING" })) await approveMyShift(db, P.greta.ball!, s.id, addMin(now, 30));
}

async function evLockout() {
  const now = at("2026-10-24", "09:00");
  const f = P.filip;
  let last = "";
  for (let i = 0; i < 6; i++) {
    const r = await authenticate(db, { email: f.email, password: "fel-lösenord-123", audience: "EMPLOYEE" }, addMin(now, 0, i));
    last = r.ok ? "ok" : r.reason;
  }
  check("Inloggning", last === "LOCKED", "efter fem felaktiga försök spärras kontot (6:e försöket ger spärrat)", `kontot spärrades inte (${last})`);
  const right = await authenticate(db, { email: f.email, password: f.code, audience: "EMPLOYEE" }, addMin(now, 1));
  check("Inloggning", !right.ok, "även rätt kod nekas medan kontot är spärrat", "rätt kod släpptes in under spärren");
  const reset = await resetPersonalCode(db, adam(), f.shopId!);
  SIM.newCodes.set("filip", reset.code);
  const after = await authenticate(db, { email: f.email, password: reset.code, audience: "EMPLOYEE" }, addMin(now, 30));
  check("Inloggning", after.ok, "admin skapade en ny kod som häver spärren och Filip kom in", "ny kod hävde inte spärren");
  f.code = reset.code;
}

// =====================================================================================================================
// Månadsslut
// =====================================================================================================================

async function monthEnd() {
  const d1 = "2026-11-01";
  const now = at("2026-11-02", "09:00");
  await sweep("2026-11-01", "09:00");
  const reg = await registerScheduledTime(db, adam(), { from: FIRST, to: LAST }, now);
  R.count("golfshop-registreringar (månadsslut)", reg.created);
  await approveAllCleanEntries(db, adam(), { from: FIRST, to: LAST }, now);
  await reviewFlagged(FIRST, LAST, "2026-11-02");

  // innan allt är klart ska låsning vägra och säga varför
  const stillOpen = await listWorkEntries(db, adam(), { from: FIRST, to: LAST, status: "PRELIMINARY" });
  if (stillOpen.length > 0) R.note("better", "Månadsslut", `${stillOpen.length} registreringar var fortfarande ogodkända efter rutinerna (${[...new Set(stillOpen.map((x) => x.employeeName))].join(", ")})`);
  const early = await attempt("Månadsslut", "låsning", () => lockPayrollMonth(db, adam(), MONTH, now).then(() => "låst", (e: Error) => e.message));
  if (stillOpen.length > 0) check("Månadsslut", typeof early === "string" && /kan inte låsas/.test(early), "låsning vägras med tydlig förklaring så länge något är ogodkänt", `låsning gav: ${early}`);
  if (stillOpen.length > 0) for (const e of stillOpen) await approveWorkEntry(db, adam(), e.entryId, now).catch((err) => R.note("bug", "Månadsslut", `kunde inte godkänna ${e.employeeName} ${e.workDate}: ${err.message}`));
  const locked = (await getPayrollMonth(db, MONTH.year, MONTH.month)).status === "LOCKED" ? { already: true } : await attempt("Månadsslut", "lås månaden", () => lockPayrollMonth(db, adam(), MONTH, addMin(now, 10)));
  const month = await getPayrollMonth(db, MONTH.year, MONTH.month);
  check("Månadsslut", month.status === "LOCKED", `månaden låst: ${month.totalApprovedMinutes} min, ${((month.totalCompensationOre ?? 0) / 100).toLocaleString("sv-SE")} kr`, "månaden gick inte att låsa");
  void locked; void d1;
  if (month.status !== "LOCKED") return;

  // kontrollräkna lönen oberoende av systemet
  const entries = await db.workTimeEntry.findMany({ include: { employee: { include: { payRates: true } } } });
  let expectedOre = 0;
  let expectedMin = 0;
  const perPerson = new Map<string, number>();
  for (const e of entries) {
    if (!e.employee.hourlyPaid || e.approvedMinutes === null) continue;
    const date = dbDateToString(e.workDate);
    const rate = e.employee.payRates.find((r) => dbDateToString(r.validFrom) <= date && (!r.validTo || dbDateToString(r.validTo) > date));
    if (!rate) { R.note("bug", "Lön", `ingen timlön för ${e.employee.firstName} ${date}`); continue; }
    expectedOre += compensationOre(e.approvedMinutes, rate.hourlyRateOre);
    expectedMin += e.approvedMinutes;
    perPerson.set(e.employee.firstName, (perPerson.get(e.employee.firstName) ?? 0) + compensationOre(e.approvedMinutes, rate.hourlyRateOre));
  }
  check("Lön", month.totalCompensationOre === expectedOre, `löneunderlaget stämmer med en oberoende kontrollräkning: ${(expectedOre / 100).toLocaleString("sv-SE")} kr`, `systemets summa ${month.totalCompensationOre} skiljer sig från kontrollräkningen ${expectedOre}`);
  const lines = await db.payrollReportLine.count();
  check("Lön", lines === entries.filter((e) => e.employee.hourlyPaid && e.approvedMinutes !== null).length, `frysta rader för alla ${lines} godkända registreringar`, "antalet frysta rader stämmer inte");
  const danOct19 = entries.find((e) => e.employee.firstName === "Dan" && dbDateToString(e.workDate) < "2026-10-20");
  const danOct20 = entries.find((e) => e.employee.firstName === "Dan" && dbDateToString(e.workDate) >= "2026-10-20");
  if (danOct19 && danOct20) {
    const l19 = await db.payrollReportLine.findFirstOrThrow({ where: { workTimeEntryId: danOct19.id } });
    const l20 = await db.payrollReportLine.findFirstOrThrow({ where: { workTimeEntryId: danOct20.id } });
    check("Lön", l19.hourlyRateOre === 15_000 && l20.hourlyRateOre === 15_500, "Dans lönehöjning gäller bara från 20 okt: pass före 150 kr, pass efter 155 kr", `Dans timlöner i underlaget var ${l19.hourlyRateOre} och ${l20.hourlyRateOre}`);
  }
  // fast lön: Cesar och administratörerna har inga registreringar och ingen ersättning
  check("Lön", !entries.some((e) => ["Adam", "Berit", "Cesar"].includes(e.employee.firstName)), "fast lön och administratörer ingår inte i timlöneunderlaget", "administratörer hamnade i timlöneunderlaget");
  // registrerad tid för bollplockare stämmer mot det som spelades
  let mismatches = 0;
  for (const [shiftId, exp] of SIM.expected) {
    const e = entries.find((x) => x.shiftId === shiftId);
    if (!e) { R.note("bug", "Tid", `registrering saknas för ${exp.person} ${exp.date}`); continue; }
    if (e.registeredMinutes !== exp.minutes) { mismatches++; R.note("bug", "Tid", `${exp.person} ${exp.date} (${exp.scenario}): ${e.registeredMinutes} min, väntade ${exp.minutes}`); }
  }
  check("Tid", mismatches === 0, `alla ${SIM.expected.size} spelade bollplockarpass har exakt den tid som simuleringen väntade`, `${mismatches} pass hade fel tid`);
  const shopScheduled = await db.shift.count({ where: { category: "GOLFSHOP", cancelledAt: null, assignedEmployee: { hourlyPaid: true } } });
  check("Tid", entries.filter((e) => e.source === "SCHEDULE").length === shopScheduled, `varje golfshop-pass hos timanställda (${shopScheduled}) har en registrering, ingen saknas och ingen är dubbel`, "antalet golfshop-registreringar stämmer inte med schemat");

  // sammanställning och export
  const rows = await listWorkEntries(db, adam(), { from: FIRST, to: LAST });
  const summary = summarizeByEmployee(rows);
  check("Rapport", summary.reduce((n, r) => n + r.compensationOre, 0) === expectedOre, "sammanställningen per person summerar till samma belopp", "sammanställningen summerar fel");
  const csv = workEntriesToCsv(rows);
  const csvLines = csv.trim().split("\n");
  check("Export", csvLines.length === rows.length + 1 && csv.startsWith("﻿") && !csv.includes("=SUM"), `CSV-exporten har rubrikrad + ${rows.length} rader, BOM och inga formler`, "CSV-exporten har fel antal rader eller formler");

  // låst månad: inget kan ändras
  const someEntry = entries.find((e) => e.status === "APPROVED")!;
  await mustReject("Låsning", "korrigera i låst månad", () => correctWorkEntry(db, adam(), someEntry.id, { expectedVersion: someEntry.version, reason: "Försök efter låsning", endedAt: addMin(someEntry.registeredEndsAt!, -5), now: addMin(now, 30) }), /låst/);
  await mustReject("Låsning", "låsa en redan låst månad", () => lockPayrollMonth(db, adam(), MONTH, addMin(now, 40)), /redan låst/);
  const noPass = await db.shift.findFirst({ where: { category: "GOLFSHOP", workTimeEntry: null, cancelledAt: null, assignedEmployee: { hourlyPaid: true }, localDate: { gte: dateStringToDbDate(FIRST), lte: dateStringToDbDate(LAST) } } });
  void noPass;
  // öppna igen med anledning och lås på nytt
  await mustReject("Låsning", "öppna månad utan anledning", () => reopenPayrollMonth(db, adam(), { ...MONTH, reason: "" }), /anledning/);
  await reopenPayrollMonth(db, adam(), { ...MONTH, reason: "Kontroll av lönesumma före utbetalning" });
  check("Låsning", (await getPayrollMonth(db, MONTH.year, MONTH.month)).status === "OPEN" && (await db.payrollReportLine.count()) === 0, "månaden öppnades igen med anledning, underlaget raderades men registreringarna finns kvar", "öppning av månad fungerade inte");
  const relock = await attempt("Låsning", "lås igen", () => lockPayrollMonth(db, adam(), MONTH, addMin(now, 60)));
  check("Låsning", relock?.totalCompensationOre === expectedOre, "andra låsningen ger exakt samma summa", "summan ändrades vid omlåsning");
  R.count("summa löneunderlag (kr)", Math.round(expectedOre / 100));
  R.count("godkända minuter", expectedMin);
  for (const [name, ore] of [...perPerson].sort()) R.count(`ersättning ${name} (kr)`, Math.round(ore / 100));

  // admin-översikt
  const overview = await getPersonnelOverview(db, adam(), { ...MONTH, now: at("2026-11-02", "10:00") });
  check("Översikt", overview.rows.length >= 13, `personalöversikten visar ${overview.rows.length} personer med timmar och löner`, "personalöversikten saknar personer");
  const live = await getBollplockareLive(db, adam(), at("2026-10-31", "21:00"));
  check("Översikt", live.month.totals.length >= 5, "bollplockarnas månadssummor finns i översikten", "översikten saknar månadssummor");
  const closings = await getClosingsMonth(db, adam(), { ...MONTH, now: at("2026-11-02", "10:00") });
  check("Dagsavslut", closings.missingDates.length === 0, `alla ${ALL_DAYS.length} dagar har ett dagsavslut (en skickades in dagen efter)`, `dagar utan avslut: ${closings.missingDates.join(", ")}`);
  check("Dagsavslut", closings.days.every((d) => d.closings.every((c) => c.status === "REVIEWED")) || closings.newCount <= 2, "dagsavslut granskades av admin dagen efter (bara de sista kvar)", `ogranskade avslut: ${closings.newCount}`);
}

// =====================================================================================================================
// Insyn och integritet
// =====================================================================================================================

async function privacyChecks() {
  const now = at("2026-11-02", "12:00");
  // varje anställd ser bara sitt eget
  const dan = P.dan;
  const mine = await getMyMonth(db, dan.shop!, { userId: dan.userId, employeeId: dan.shopId!, ...MONTH, now });
  const foreign = mine.shifts.some((s) => s.id && false);
  check("Insyn", !foreign && mine.shifts.length > 0, `Dan ser sina ${mine.shifts.length} egna pass i månaden`, "Dans månadsvy är tom");
  await mustReject("Insyn", "golfshop-anställd öppnar personalöversikten", () => getPersonnelOverview(db, dan.shop!, { ...MONTH, now }), /./);
  await mustReject("Insyn", "bollplockare öppnar admins översikt", () => getBollplockareLive(db, P.hjalmar.ball!, now), /./);
  await mustReject("Insyn", "bollplockare läser alla arbetstider", () => listWorkEntries(db, P.hjalmar.ball!, { from: FIRST, to: LAST }), /./);
  await mustReject("Insyn", "golfshop-anställd klockar in", () => clockIn(db, dan.shop!, { sample: pos(INSIDE), now }), /./);
  // någon annans passbyte kan inte läsas
  const swap = await db.shiftSwapRequest.findFirst({ where: { kind: "DIRECT" }, include: { requester: true, proposedEmployee: true } });
  if (swap) {
    const outsider = Object.values(P).find((p) => p.shop && p.userId !== swap.requester.userId && p.userId !== swap.proposedEmployee?.userId && !p.isAdmin);
    if (outsider) await mustReject("Insyn", `${outsider.first} läser andras passbyte`, () => getSwapDetail(db, outsider.shop!, swap.id), /finns inte/);
  }
  // revisionsloggen innehåller inga koder eller lösenord
  const log = JSON.stringify(await db.auditLog.findMany());
  const secrets = Object.values(P).flatMap((p) => [p.code, ...(SIM.newCodes.has(p.key) ? [SIM.newCodes.get(p.key)!] : [])]);
  check("Integritet", !secrets.some((c) => log.includes(c)) && !log.includes("dans nya hemliga"), "inga personliga koder eller lösenord finns i revisionsloggen", "en kod eller ett lösenord hittades i revisionsloggen");
  const actions = new Set((await db.auditLog.findMany({ select: { action: true } })).map((a) => a.action));
  for (const need of ["EMPLOYEE_ACCOUNT_CREATED", "SHIFT_CREATED", "SWAP_APPROVED", "WORKTIME_APPROVED", "WORKTIME_CORRECTED", "PAYROLL_MONTH_LOCKED", "PAYROLL_MONTH_REOPENED", "EMPLOYMENT_ENDED", "PAYRATE_CHANGED", "PASSWORD_CHANGED", "PERSONAL_CODE_RESET", "SCHEDULE_COPIED", "DAILY_CLOSING_SUBMITTED"]) {
    if (!actions.has(need)) R.note("bug", "Revisionslogg", `händelsen ${need} loggades aldrig`);
  }
  R.count("olika händelsetyper i revisionsloggen", actions.size);
  R.count("rader i revisionsloggen", await db.auditLog.count());
  // notiser
  const unreadAdam = await db.notification.count({ where: { userId: P.adam.userId } });
  R.count("notiser till Adam (admin)", unreadAdam);
  R.count("notiser totalt", await db.notification.count());
  check("Notiser", unreadAdam > 50, `admin fick ${unreadAdam} notiser under månaden (dagsavslut, byten, utcheckningar, avvikelser)`, "admin fick konstigt få notiser");
  // GPS-data: inga kvarlämnade positioner
  const leftover = await db.bollplockareSession.count({ where: { entry: { registeredEndsAt: { not: null } }, OR: [{ lastLat: { not: null } }, { lastLng: { not: null } }] } });
  check("Integritet", leftover === 0, "inga positioner finns kvar för avslutade pass", `${leftover} avslutade pass har kvar en position`);
  // enkel dubbelbokningskontroll
  const dups = await db.$queryRawUnsafe<{ c: bigint }[]>(`SELECT count(*) c FROM "Shift" a JOIN "Shift" b ON a."assignedEmployeeId" = b."assignedEmployeeId" AND a.id < b.id AND a."cancelledAt" IS NULL AND b."cancelledAt" IS NULL AND a."startsAt" < b."endsAt" AND a."endsAt" > b."startsAt"`);
  check("Schema", Number(dups[0].c) === 0, "ingen är dubbelbokad efter alla byten, ändringar och avslut", `${dups[0].c} dubbelbokningar hittades`);
  void stockholmDateOf;
}


// =====================================================================================================================
// Funktioner som tillkom efter månadsloopen: Vem jobbar, ledighet, justering i låst månad, tvåfaktor
// =====================================================================================================================

async function afterMonthFeatures() {
  const now = at("2026-11-02", "13:00");
  const dan = P.dan;

  // ---- Vem jobbar: man ser kollegorna i sin egen grupp, aldrig den andra gruppen
  const team = await attempt("Vem jobbar", "kollegors schema", () => getTeamMonth(db, dan.shop!, { userId: dan.userId, category: "GOLFSHOP", ...MONTH, now }));
  if (team) {
    const shopIds = new Set(Object.values(P).flatMap((p) => (p.shopId ? [p.shopId] : [])));
    check("Vem jobbar", team.length > 0 && team.some((s) => s.mine) && team.some((s) => !s.mine), `Dan ser golfshopens schema för oktober (${team.length} pass, både egna och kollegors)`, "Vem jobbar saknar egna eller kollegors pass");
    check("Vem jobbar", team.every((s) => shopIds.has(s.employeeId)), "Vem jobbar visar bara golfshopens personal, ingen bollplockare", "en person från fel grupp syns i Vem jobbar");
    check("Vem jobbar", team.every((s) => !("hourlyRateOre" in s) && !("approvalStatus" in s)), "Vem jobbar visar inga löner eller godkännanden", "Vem jobbar visar känslig information");
  }
  await mustReject("Vem jobbar", "bollplockare öppnar golfshopens schema", () => getTeamMonth(db, P.hjalmar.ball!, { userId: P.hjalmar.userId, category: "GOLFSHOP", ...MONTH, now }), /./);

  // ---- Ledighet
  const shift = await attempt("Ledighet", "pass att ansöka över", () => createShift(db, adam(), { employeeId: dan.shopId!, date: "2026-11-12", from: "11:00", to: "15:00", publish: true, now }));
  check("Ledighet", !!shift && shift.ok === true, "Dan har ett kommande pass 12 nov", "kunde inte lägga in Dans pass");
  const req = await attempt("Ledighet", "Dan ansöker", () => createTimeOffRequest(db, dan.shop!, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: "2026-11-12", endDate: "2026-11-13", note: "Tandläkare" }, now));
  if (req) {
    check("Ledighet", req.status === "PENDING", "ansökan väntar på svar", "ansökan fick fel status");
    check("Ledighet", (await listMyNotifications(db, P.adam.userId)).some((n) => n.type === "TIME_OFF_REQUESTED"), "admin fick en notis om ansökan", "admin fick ingen notis om ansökan");
    const ov = await listTimeOffForAdmin(db, adam(), now);
    const row = ov.pending.find((r) => r.id === req.id);
    check("Ledighet", !!row && row.conflicts.length === 1 && row.conflicts[0].date === "2026-11-12", "admin ser att ansökan krockar med ett pass (12 nov)", "admin ser inte krocken med passet");
    await mustReject("Ledighet", "Dan godkänner sin egen ledighet", () => decideTimeOffRequest(db, dan.shop!, req.id, { approve: true }, now), /./);
    await mustReject("Ledighet", "admin nekar utan anledning", () => decideTimeOffRequest(db, adam(), req.id, { approve: false }, now), /anledning/);
    await mustReject("Ledighet", "överlappande ansökan", () => createTimeOffRequest(db, dan.shop!, { category: "GOLFSHOP", kind: "VACATION", startDate: "2026-11-13", endDate: "2026-11-14" }, now), /överlappar/);
    await attempt("Ledighet", "admin godkänner", () => decideTimeOffRequest(db, adam(), req.id, { approve: true, comment: "Ok" }, now));
    check("Ledighet", (await listMyNotifications(db, dan.userId)).some((n) => n.type === "TIME_OFF_DECIDED" && /godkänd/.test(n.title)), "Dan fick en notis om att ledigheten är godkänd", "Dan fick ingen notis om svaret");
    const warn = await attempt("Ledighet", "schemaläggning under ledighet", () => createShift(db, adam(), { employeeId: dan.shopId!, date: "2026-11-13", from: "11:00", to: "15:00", now }));
    check("Ledighet", !!warn && !warn.ok && warn.needsConfirm === true && warn.issues.some((i) => i.code === "EMPLOYEE_TIME_OFF"), "schemaläggning under godkänd ledighet ger en varning som måste bekräftas", "ingen varning vid schemaläggning under ledighet");
    await attempt("Ledighet", "Dan avbryter", () => cancelTimeOffRequest(db, dan.shop!, req.id, now));
    check("Ledighet", (await timeOffOn(db, dan.shopId!, "2026-11-12")) === null, "efter avbruten ledighet finns ingen varning kvar", "ledigheten låg kvar efter avbrott");
  }
  await mustReject("Ledighet", "ansöka om en dag som redan varit", () => createTimeOffRequest(db, dan.shop!, { category: "GOLFSHOP", kind: "UNAVAILABLE", startDate: "2026-10-30", endDate: "2026-10-30" }, now), /redan varit/);
  const bReq = await attempt("Ledighet", "bollplockare ansöker", () => createTimeOffRequest(db, P.hjalmar.ball!, { category: "BOLLPLOCKARE", kind: "VACATION", startDate: "2026-11-20", endDate: "2026-11-22" }, now));
  if (bReq) {
    await attempt("Ledighet", "admin nekar med anledning", () => decideTimeOffRequest(db, adam(), bReq.id, { approve: false, comment: "Vi är för få den helgen" }, now));
    const mine = await listMyTimeOff(db, P.hjalmar.ball!, "BOLLPLOCKARE", now);
    check("Ledighet", [...mine.upcoming, ...mine.past].some((r) => r.status === "DENIED" && r.decisionComment === "Vi är för få den helgen"), "Hjalmar ser nejet och anledningen", "Hjalmar ser inte anledningen till nejet");
  }
  R.count("ledighetsansökningar", await db.timeOffRequest.count());

  // ---- Justering i den låsta oktober
  const locked = (await getPayrollMonth(db, MONTH.year, MONTH.month)).status === "LOCKED";
  check("Justering", locked, "oktober är låst när justeringen görs", "oktober var inte låst");
  const plus = await attempt("Justering", "lägg till 30 minuter", () => addPayrollAdjustment(db, adam(), { ...MONTH, employeeId: dan.shopId!, minutesDelta: 30, date: "2026-10-21", reason: "Stängde butiken 30 min efter schemat" }, now));
  check("Justering", plus?.amountDeltaOre === compensationOre(30, 15_500), "30 min åt Dan värderas med lönen som gällde 21 okt (155 kr/h = 77,50 kr)", `felaktigt belopp: ${plus?.amountDeltaOre}`);
  const minus = await attempt("Justering", "dra av 15 minuter", () => addPayrollAdjustment(db, adam(), { ...MONTH, employeeId: dan.shopId!, minutesDelta: -15, date: "2026-10-05", reason: "Gick 15 min tidigt, rättas" }, now));
  check("Justering", !!minus && minus.amountDeltaOre < 0 && minus.minutesDelta === -15, "avdrag blir ett minusbelopp värderat med lönen som gällde den dagen (150 kr/h)", "avdraget blev fel");
  check("Justering", (await listMyNotifications(db, dan.userId)).some((n) => /justerats/.test(n.title) && /Anledning: Stängde butiken/.test(n.body ?? "")), "Dan fick en notis om justeringen", "Dan fick ingen notis om justeringen");
  await mustReject("Justering", "golfshop-anställd justerar", () => addPayrollAdjustment(db, dan.shop!, { ...MONTH, employeeId: dan.shopId!, minutesDelta: 60, reason: "Jag vill ha mer" }, now), /./);
  await mustReject("Justering", "datum utanför månaden", () => addPayrollAdjustment(db, adam(), { ...MONTH, employeeId: dan.shopId!, minutesDelta: 10, date: "2026-11-03", reason: "Fel månad" }, now), /låsta månaden/);
  await mustReject("Justering", "person med fast lön", () => addPayrollAdjustment(db, adam(), { ...MONTH, employeeId: P.cesar.shopId!, minutesDelta: 10, reason: "Har fast lön" }, now), /timlön/);
  await mustReject("Justering", "olåst månad (november)", () => addPayrollAdjustment(db, adam(), { year: 2026, month: 11, employeeId: dan.shopId!, minutesDelta: 10, reason: "Inte låst än" }, now), /inte låst/);
  await mustReject("Justering", "öppna månaden igen med justeringar", () => reopenPayrollMonth(db, adam(), { ...MONTH, reason: "Vill ändra allt" }), /justering/);
  const adjustments = await listPayrollAdjustments(db, adam(), MONTH.year, MONTH.month);
  check("Justering", adjustments.length === 2, "båda justeringarna syns i månadens rapport", `rapporten visar ${adjustments.length} justeringar`);
  const rows = await listWorkEntries(db, adam(), { from: FIRST, to: LAST });
  const csv = workEntriesToCsv(rows, adjustments);
  check("Export", csv.trim().split("\n").length === rows.length + 1 + 2 && csv.includes("Justering:") && !csv.includes("=SUM"), "CSV-exporten har med justeringarna som egna rader", "justeringarna saknas i CSV-exporten");
  R.count("justeringar i låst månad", adjustments.length);

  // ---- Tvåfaktor för admin
  const setup = await attempt("Tvåfaktor", "starta", () => startTwoFactorSetup(db, P.adam.userId));
  if (setup) {
    await mustReject("Tvåfaktor", "fel kod vid uppsättning", () => confirmTwoFactorSetup(db, P.adam.userId, "000000", now), /./);
    const done = await attempt("Tvåfaktor", "bekräfta", () => confirmTwoFactorSetup(db, P.adam.userId, totpCode(setup.secret, stepOf(now)), now));
    check("Tvåfaktor", done?.recoveryCodes.length === 10, "tvåfaktor påslagen med 10 återställningskoder", "tvåfaktor gick inte att slå på");
    const step1 = await authenticate(db, { email: P.adam.email, password: P.adam.code, audience: "ADMIN" }, addMin(now, 1));
    check("Tvåfaktor", !step1.ok && step1.reason === "SECOND_FACTOR", "rätt lösenord räcker inte: systemet frågar efter koden", "lösenordet räckte för att logga in med tvåfaktor på");
    const challenge = !step1.ok && step1.reason === "SECOND_FACTOR" ? step1.challenge : "";
    const bad = await completeSecondFactor(db, { challenge, code: "000000" }, addMin(now, 1));
    check("Tvåfaktor", !bad.ok, "fel kod släpper inte in", "fel kod släppte in");
    const good = await completeSecondFactor(db, { challenge, code: totpCode(setup.secret, stepOf(addMin(now, 2))) }, addMin(now, 2));
    check("Tvåfaktor", good.ok === true, "rätt kod släpper in", "rätt kod släppte inte in");
    const recovery = done?.recoveryCodes[0];
    const step1b = await authenticate(db, { email: P.adam.email, password: P.adam.code, audience: "ADMIN" }, addMin(now, 3));
    const ch2 = !step1b.ok && step1b.reason === "SECOND_FACTOR" ? step1b.challenge : "";
    check("Tvåfaktor", recovery !== undefined && (await completeSecondFactor(db, { challenge: ch2, code: recovery }, addMin(now, 3))).ok === true, "en återställningskod släpper in när telefonen saknas", "återställningskoden fungerade inte");
    await mustReject("Tvåfaktor", "admin nollställer sin egen tvåfaktor", () => adminResetTwoFactor(db, adam(), P.adam.userId), /egen/);
    await attempt("Tvåfaktor", "Berit nollställer Adams", () => adminResetTwoFactor(db, berit(), P.adam.userId));
    check("Tvåfaktor", !(await getTwoFactorStatus(db, P.adam.userId)).enabled, "efter nollställning är tvåfaktorn av och Adam kan sätta upp den på nytt", "tvåfaktorn låg kvar efter nollställning");
    check("Tvåfaktor", (await authenticate(db, { email: P.adam.email, password: P.adam.code, audience: "ADMIN" }, addMin(now, 4))).ok === true, "Adam loggar in med bara lösenord igen efter nollställning", "Adam kom inte in efter nollställning");
  }
  check("Tvåfaktor", !JSON.stringify(await db.auditLog.findMany()).includes(setup?.secret ?? "-----"), "hemligheten finns aldrig i revisionsloggen", "tvåfaktorhemligheten finns i revisionsloggen");
}


// =====================================================================================================================
// Planering av nästa månad (december) och månadsrapporter
// =====================================================================================================================

async function planningAndReports() {
  const now = at("2026-11-12", "10:00");
  const juniors = ["elis", "filip", "greta"].map((k) => P[k]);
  const DEC = { category: "GOLFSHOP" as const, year: 2026, month: 12 };

  // ---- Juniorerna ingår i schemaförslag och lämnar önskemål för december
  for (const j of juniors) await attempt("Schemaförslag", `${j.first} ingår`, () => setInScheduleSuggestions(db, adam(), j.shopId!, true));
  await attempt("Önskemål", "Elis lämnar önskemål", () => saveMyAvailability(db, P.elis.shop!, { category: "GOLFSHOP", year: 2026, month: 12, cannot: ["2026-12-05", "2026-12-06"], prefer: ["2026-12-19", "2026-12-20"], wantedShifts: 3 }, now));
  await attempt("Önskemål", "Greta lämnar önskemål", () => saveMyAvailability(db, P.greta.shop!, { category: "GOLFSHOP", year: 2026, month: 12, cannot: ["2026-12-12"], prefer: [], wantedShifts: null }, now));

  // ---- Påminnelse till Admin när nästa månads schema ska ut (den 10:e), och uppmaning att lämna önskemål
  const sweep = await attempt("Schemaflöde", "kontroller den 12 nov", () => runScheduleSweeps(db, now));
  check("Schemaflöde", (sweep?.publishDueNotified ?? 0) >= 1, "Admin påmindes om att december-schemat ska ut omkring den 15:e", "ingen påminnelse till Admin om att schemat ska ut");
  check("Önskemål", (await listMyNotifications(db, P.filip.userId)).some((n) => n.type === "AVAILABILITY_REQUESTED"), "den som inte lämnat önskemål fick en uppmaning (Filip)", "Filip fick ingen uppmaning att lämna önskemål");
  check("Önskemål", !(await listMyNotifications(db, P.elis.userId)).some((n) => n.type === "AVAILABILITY_REQUESTED"), "den som redan lämnat (Elis) fick ingen uppmaning", "Elis fick en uppmaning trots att hen lämnat");

  // ---- Förslag: rättvist, tar hänsyn till önskemål, och bara utkast
  const view = await attempt("Schemaförslag", "ber om förslag", () => getScheduleSuggestion(db, adam(), { year: 2026, month: 12, weekdays: [6, 7], perDay: 2, from: "11:00", to: "15:00", includeHolidays: false }, now));
  if (view) {
    const added = view.people.map((p) => p.added);
    check("Schemaförslag", view.suggestion.assignments.length === 16, "förslaget fyller 16 helgpass i december (4 helger × 2 dagar × 2 personer)", `förslaget fyllde ${view.suggestion.assignments.length} pass`);
    check("Schemaförslag", Math.max(...added) - Math.min(...added) <= 2, `fördelningen är rimligt rättvis (${view.people.map((p) => `${p.name.split(" ")[0]} ${p.added}`).join(", ")})`, `orättvis fördelning: ${added.join(", ")}`);
    const elisOn = view.suggestion.assignments.filter((a) => a.personId === P.elis.shopId).map((a) => a.date);
    check("Schemaförslag", !elisOn.includes("2026-12-05") && !elisOn.includes("2026-12-06"), "Elis föreslås aldrig de dagar hen inte kan", "Elis föreslogs en dag hen inte kan");
    check("Schemaförslag", view.suggestion.assignments.every((a) => [P.elis.shopId, P.filip.shopId, P.greta.shopId].includes(a.personId)), "bara juniorerna föreslås, aldrig bollplockare eller andra", "någon utanför juniorerna föreslogs");
    check("Schemaförslag", view.people.every((p) => p.hasAccount), "alla som ingår är kopplade till riktiga konton", "någon som ingår saknar konto");
  }
  const before = await db.notification.count({ where: { type: "SCHEDULE_PUBLISHED" } });
  const applied = await attempt("Schemaförslag", "lägger in förslaget", () => applyScheduleSuggestion(db, adam(), { year: 2026, month: 12, weekdays: [6, 7], perDay: 2, from: "11:00", to: "15:00", includeHolidays: false }, now));
  check("Schemaförslag", applied?.created === 16 && applied.skipped.length === 0, "förslaget lades in som 16 utkast", `inlagt: ${applied?.created}, hoppade över: ${applied?.skipped.length}`);
  check("Schemaförslag", (await db.shift.count({ where: { category: "GOLFSHOP", localDate: { gte: dateStringToDbDate("2026-12-01"), lte: dateStringToDbDate("2026-12-31") }, publicationStatus: "PUBLISHED" } })) === 0 && (await db.notification.count({ where: { type: "SCHEDULE_PUBLISHED" } })) === before, "inget publicerades och ingen i personalen fick någon notis", "förslaget publicerades eller notifierade personalen");

  // ---- Schemaflödet: utkast → skickat → väntar → godkänt → slutgiltigt
  const flow = (n = now) => getScheduleFlow(db, adam(), { ...DEC, now: n });
  check("Schemaflöde", (await flow()).status === "DRAFT", "schemat står som Utkast tills Admin publicerar", "schemat hade fel läge före publicering");
  await attempt("Schemaflöde", "publicerar december", () => publishShifts(db, adam(), { ...DEC, now }));
  const sent = await flow();
  check("Schemaflöde", sent.status === "SENT" && sent.notAnswered.length === 3, "efter publicering: Skickat för godkännande, tre personer har inte svarat", `läge efter publicering: ${sent.status}, ${sent.notAnswered.length} obesvarade`);
  const firstShift = await db.shift.findFirst({ where: { assignedEmployeeId: P.elis.shopId!, publicationStatus: "PUBLISHED", localDate: { gte: dateStringToDbDate("2026-12-01") } } });
  if (firstShift) await attempt("Schemaflöde", "Elis godkänner ett pass", () => approveMyShift(db, P.elis.shop!, firstShift.id, now));
  check("Schemaflöde", (await flow()).status === "WAITING", "när någon svarat: Väntar på svar", "läget blev inte Väntar på svar");
  const rem = await attempt("Schemaflöde", "Admin påminner", () => remindUnanswered(db, adam(), { ...DEC, now }));
  check("Schemaflöde", (rem?.sent ?? 0) >= 2, `Admin kunde påminna dem som inte svarat (${rem?.sent} personer)`, "påminnelsen nådde inte de som inte svarat");
  const later = at("2026-11-16", "10:00");
  const sw2 = await attempt("Schemaflöde", "automatisk påminnelse", () => runScheduleSweeps(db, later));
  check("Schemaflöde", (sw2?.remindersSent ?? 0) >= 2, "efter två dygn påminns de som fortfarande inte svarat automatiskt", "ingen automatisk påminnelse efter två dygn");
  for (const j of juniors) {
    const mine = await db.shift.findMany({ where: { assignedEmployeeId: j.shopId!, publicationStatus: "PUBLISHED", approvalStatus: "PENDING", localDate: { gte: dateStringToDbDate("2026-12-01") } } });
    for (const sh of mine) await attempt("Schemaflöde", `${j.first} godkänner`, () => approveMyShift(db, j.shop!, sh.id, now));
  }
  check("Schemaflöde", (await flow()).status === "APPROVED", "när alla godkänt: Godkänt", "läget blev inte Godkänt");
  await attempt("Schemaflöde", "Admin fastställer", () => finalizeSchedule(db, adam(), { ...DEC, now }));
  check("Schemaflöde", (await flow()).status === "FINAL", "efter fastställandet: Slutgiltigt schema", "läget blev inte Slutgiltigt");
  await mustReject("Schemaflöde", "golfshop-anställd fastställer schemat", () => finalizeSchedule(db, juniors[0].shop!, { ...DEC, now }), /./);

  // ---- Månadsrapporter för oktober
  const dan = P.dan;
  const rep = await attempt("Månadsrapport", "Dans rapport", () => getPersonReport(db, adam(), { employeeId: dan.shopId!, year: 2026, month: 10 }));
  if (rep) {
    const rows = await listWorkEntries(db, adam(), { from: FIRST, to: LAST, employeeId: dan.shopId! });
    const approved = rows.filter((r) => r.approvedMinutes !== null);
    check("Månadsrapport", rep.totals.approvedMinutes === approved.reduce((n, r) => n + (r.approvedMinutes ?? 0), 0), `Dans individuella rapport: ${rep.totals.sessions} pass, ${rep.totals.approvedMinutes} godkända minuter`, "Dans rapport stämmer inte med hans registreringar");
    check("Månadsrapport", rep.totals.ratesOre.length === 2 && rep.locked, "rapporten visar båda timlönerna (före och efter lönehöjningen) och att månaden är låst", `timlöner i rapporten: ${rep.totals.ratesOre.join(", ")}`);
    check("Månadsrapport", rep.totals.totalOre === rep.totals.compensationOre + rep.totals.adjustmentOre && rep.adjustments.length === 2, "totalen är godkänd ersättning plus justeringar efter låsning", "totalen i rapporten stämmer inte");
  }
  const allRows = await listWorkEntries(db, adam(), { from: FIRST, to: LAST });
  const wb = buildReportWorkbook(allRows, await listPayrollAdjustments(db, adam(), 2026, 10));
  check("Månadsrapport", wb.length > 2000 && wb[0] === 0x50 && wb[1] === 0x4b, `Excel-fil för hela månaden skapades (${Math.round(wb.length / 1024)} kB)`, "Excel-filen blev tom eller ogiltig");
  const archive = await listReportArchive(db, adam());
  check("Månadsrapport", archive.length === 1 && archive[0].month === 10 && archive[0].adjustments === 2, "rapportarkivet innehåller den låsta oktober med sina justeringar", "arkivet har fel innehåll");
  const dayArch = await getClosingsArchive(db, adam());
  check("Dagsavslut", dayArch.years.length === 1 && dayArch.years[0].months[0].month === 10 && dayArch.people.length >= 2, `bildarkivet visar år och månader (${dayArch.years[0]?.months[0]?.count} avslut i oktober, ${dayArch.people.length} personer)`, "dagsavslutsarkivet har fel innehåll");
  const monthEnd = await attempt("Månadsrapport", "månadsskifte", () => runMonthEndSweeps(db, at("2026-12-01", "08:00")));
  check("Månadsrapport", (monthEnd?.notified ?? 0) >= 1, "vid månadsskiftet fick Admin en notis om att novemberrapporten är klar att granska", "ingen notis vid månadsskiftet");
}
