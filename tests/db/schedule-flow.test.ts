import { beforeEach, describe, expect, it } from "vitest";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { listMyNotifications } from "@/server/services/notifications";
import { finalizeSchedule, getPublishDue, getScheduleFlow, remindUnanswered, runScheduleSweeps } from "@/server/services/schedule-flow";
import { approveMyShift } from "@/server/services/shift-response";
import { createShift, publishShifts } from "@/server/services/shifts";
import { createSwapRequest } from "@/server/services/swaps";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-12T10:00:00Z");
const DEC = { category: "GOLFSHOP" as const, year: 2026, month: 12 };

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const mk = (n: string) => makeEmployee(db, { firstName: n, lastName: "X", category: "GOLFSHOP" });
  const [erik, olle, pia] = [await mk("Erik"), await mk("Olle"), await mk("Pia")];
  const act = (u: { id: string }) => ({ id: u.id, role: "GOLFSHOP" }) as const;
  const shifts: Record<string, string> = {};
  const add = async (key: string, e: { employee: { id: string } }, date: string, publish = false) => {
    const r = await createShift(db, admin, { employeeId: e.employee.id, date, from: "11:00", to: "15:00", publish, now: NOW });
    if (!r.ok) throw new Error("shift");
    shifts[key] = r.shiftId;
  };
  await add("e1", erik, "2026-12-05");
  await add("e2", erik, "2026-12-12");
  await add("o1", olle, "2026-12-06");
  await add("p1", pia, "2026-12-13");
  return { admin, adminUser, erik, olle, pia, eAct: act(erik.user!), oAct: act(olle.user!), pAct: act(pia.user!), shifts, add };
}
const flow = (w: { admin: { id: string; role: "ADMIN" } }, now = NOW) => getScheduleFlow(db, w.admin, { ...DEC, now });

describe("schemats läge", () => {
  it("utkast → skickat → väntar på svar → godkänt → slutgiltigt, och slutgiltigt försvinner när något ändras", async () => {
    const w = await world();
    expect((await flow(w)).status).toBe("DRAFT");
    await publishShifts(db, w.admin, { ...DEC, now: NOW });
    const sent = await flow(w);
    expect([sent.status, sent.counts.pending, sent.notAnswered.map((n) => n.name)]).toEqual(["SENT", 4, ["Erik X", "Olle X", "Pia X"]]);
    await approveMyShift(db, w.oAct, w.shifts.o1, NOW);
    expect((await flow(w)).status).toBe("WAITING");
    expect((await flow(w)).notAnswered.map((n) => n.name)).toEqual(["Erik X", "Pia X"]);
    for (const [a, k] of [[w.eAct, "e1"], [w.eAct, "e2"], [w.pAct, "p1"]] as const) await approveMyShift(db, a, w.shifts[k], NOW);
    expect((await flow(w)).status).toBe("APPROVED");

    const { notified } = await finalizeSchedule(db, w.admin, { ...DEC, now: NOW });
    expect(notified).toBe(3);
    expect((await flow(w)).status).toBe("FINAL");
    expect((await listMyNotifications(db, w.erik.user!.id)).some((n) => n.type === "SCHEDULE_FINALIZED")).toBe(true);
    expect(await db.auditLog.count({ where: { action: "SCHEDULE_FINALIZED" } })).toBe(1);
    await expect(finalizeSchedule(db, w.admin, { ...DEC, now: NOW })).rejects.toThrow(/redan fastställt/);

    // ett nytt pass efter fastställandet: schemat är inte längre slutgiltigt
    await w.add("e3", w.erik, "2026-12-19", true);
    expect((await flow(w)).status).not.toBe("FINAL");
  });

  it("en begärd ändring syns som Ändring begärd", async () => {
    const w = await world();
    await publishShifts(db, w.admin, { ...DEC, now: NOW });
    await createSwapRequest(db, w.eAct, { shiftId: w.shifts.e1, kind: "CHANGE", reason: "Förhinder", now: NOW });
    const f = await flow(w);
    expect([f.status, f.changeRequests.map((c) => c.name)]).toEqual(["CHANGE_REQUESTED", ["Erik X"]]);
  });

  it("gamla pass som ingen hann svara på räknas inte som obesvarade", async () => {
    const w = await world();
    await publishShifts(db, w.admin, { ...DEC, now: NOW });
    const late = new Date("2026-12-14T10:00:00Z"); // alla pass har varit
    expect((await flow(w, late)).counts.pending).toBe(0);
  });
});

describe("fastställa schemat", () => {
  it("kräver publicerat schema, inga utkast och inga begärda ändringar; obesvarade kräver ett uttryckligt val", async () => {
    const w = await world();
    await expect(finalizeSchedule(db, w.admin, { ...DEC, now: NOW })).rejects.toThrow(/Publicera schemat först/);
    await publishShifts(db, w.admin, { ...DEC, now: NOW });
    await w.add("e3", w.erik, "2026-12-19"); // nytt utkast
    await expect(finalizeSchedule(db, w.admin, { ...DEC, now: NOW })).rejects.toThrow(/inte är publicerade/);
    await publishShifts(db, w.admin, { ...DEC, now: NOW });
    await expect(finalizeSchedule(db, w.admin, { ...DEC, now: NOW })).rejects.toThrow(/inte besvarade/);
    await createSwapRequest(db, w.eAct, { shiftId: w.shifts.e1, kind: "CHANGE", reason: "Förhinder", now: NOW });
    await expect(finalizeSchedule(db, w.admin, { ...DEC, acceptUnanswered: true, now: NOW })).rejects.toThrow(/bett om en ändring/);
  });

  it("Admin kan fastställa trots obesvarade pass, och senare svar gör inte schemat ofastställt", async () => {
    const w = await world();
    await publishShifts(db, w.admin, { ...DEC, now: NOW });
    await finalizeSchedule(db, w.admin, { ...DEC, acceptUnanswered: true, now: NOW });
    expect((await flow(w)).status).toBe("FINAL");
    await approveMyShift(db, w.oAct, w.shifts.o1, NOW);
    expect((await flow(w)).status).toBe("FINAL");
  });

  it("bara Admin", async () => {
    const w = await world();
    await publishShifts(db, w.admin, { ...DEC, now: NOW });
    await expect(finalizeSchedule(db, w.eAct, { ...DEC, now: NOW })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getScheduleFlow(db, w.eAct, { ...DEC, now: NOW })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("påminnelser", () => {
  it("Admin påminner bara de som inte svarat, och samma person får inte en ny inom en timme", async () => {
    const w = await world();
    await publishShifts(db, w.admin, { ...DEC, now: NOW });
    await approveMyShift(db, w.oAct, w.shifts.o1, NOW);
    expect(await remindUnanswered(db, w.admin, { ...DEC, now: NOW })).toEqual({ sent: 2, withoutLogin: 0 });
    expect((await listMyNotifications(db, w.erik.user!.id)).find((n) => n.type === "SCHEDULE_REMINDER")?.title).toContain("2 pass");
    expect((await listMyNotifications(db, w.olle.user!.id)).some((n) => n.type === "SCHEDULE_REMINDER")).toBe(false);
    expect((await remindUnanswered(db, w.admin, { ...DEC, now: new Date(NOW.getTime() + 600_000) })).sent).toBe(0);
    expect((await remindUnanswered(db, w.admin, { ...DEC, now: new Date(NOW.getTime() + 2 * 3_600_000) })).sent).toBe(2);
    await expect(remindUnanswered(db, w.eAct, { ...DEC, now: NOW })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("ingen att påminna när alla svarat", async () => {
    const w = await world();
    await publishShifts(db, w.admin, { ...DEC, now: NOW });
    for (const [a, k] of [[w.eAct, "e1"], [w.eAct, "e2"], [w.oAct, "o1"], [w.pAct, "p1"]] as const) await approveMyShift(db, a, w.shifts[k], NOW);
    await expect(remindUnanswered(db, w.admin, { ...DEC, now: NOW })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("automatiska kontroller", () => {
  it("Admin påminns när schemat för nästa månad ska ut: en gång per steg, bara för grupper med personal, och inte efter publicering", async () => {
    const w = await world(); // bara golfshop har personal
    const adminNotes = async () => (await listMyNotifications(db, w.adminUser.id)).filter((n) => n.type === "SCHEDULE_PUBLISH_DUE");
    const at = (d: string) => new Date(`${d}T10:00:00Z`);
    expect(await runScheduleSweeps(db, at("2026-11-09"))).toMatchObject({ publishDueNotified: 0, remindersSent: 0 });
    expect((await getPublishDue(db, at("2026-11-10"))).map((d) => [d.category, d.month, d.stage])).toEqual([["GOLFSHOP", 12, "SOON"]]);
    expect((await runScheduleSweeps(db, at("2026-11-10"))).publishDueNotified).toBe(1);
    expect((await runScheduleSweeps(db, at("2026-11-11"))).publishDueNotified).toBe(0); // samma steg: inte igen
    expect((await adminNotes())[0].title).toContain("Snart dags");
    await runScheduleSweeps(db, at("2026-11-15"));
    await runScheduleSweeps(db, at("2026-11-18"));
    expect((await adminNotes()).map((n) => n.title.split(":")[0]).sort()).toEqual(["Idag är dagen att skicka ut schemat", "Schemat är försenat", "Snart dags att skicka ut schemat"]);
    await publishShifts(db, w.admin, { ...DEC, now: at("2026-11-18") });
    expect(await getPublishDue(db, at("2026-11-19"))).toEqual([]);
  });

  it("personal som inte svarat påminns efter två dygn, med minst två dygn emellan och högst tre gånger", async () => {
    const w = await world();
    await publishShifts(db, w.admin, { ...DEC, now: NOW }); // 12 nov 10.00
    await approveMyShift(db, w.oAct, w.shifts.o1, NOW);
    const at = (d: string, h = "10") => new Date(`${d}T${h}:00:00Z`);
    const reminders = async () => (await db.notification.count({ where: { type: "SCHEDULE_REMINDER" } }));
    await runScheduleSweeps(db, at("2026-11-13")); // < 48 h
    expect(await reminders()).toBe(0);
    await runScheduleSweeps(db, at("2026-11-14", "11")); // Erik och Pia
    expect(await reminders()).toBe(2);
    await runScheduleSweeps(db, at("2026-11-15"));
    expect(await reminders()).toBe(2); // för tidigt igen
    await runScheduleSweeps(db, at("2026-11-17"));
    await runScheduleSweeps(db, at("2026-11-20"));
    expect(await reminders()).toBe(6); // tre var
    await runScheduleSweeps(db, at("2026-11-25"));
    expect(await reminders()).toBe(6); // taket nått
    expect((await listMyNotifications(db, w.olle.user!.id)).some((n) => n.type === "SCHEDULE_REMINDER")).toBe(false); // Olle svarade
  });

  it("ett fastställt schema påminns inte om", async () => {
    const w = await world();
    await publishShifts(db, w.admin, { ...DEC, now: NOW });
    await finalizeSchedule(db, w.admin, { ...DEC, acceptUnanswered: true, now: NOW });
    await runScheduleSweeps(db, new Date("2026-11-20T10:00:00Z"));
    expect(await db.notification.count({ where: { type: "SCHEDULE_REMINDER" } })).toBe(0);
  });
});
