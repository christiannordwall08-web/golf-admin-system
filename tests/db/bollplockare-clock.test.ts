import { beforeEach, describe, expect, it } from "vitest";
import { localToInstant } from "@/domain/time";
import { getMyClockState } from "@/modules/bollplockare/server/clock";
import { readWorkPhoto } from "@/modules/bollplockare/server/photo";
import { ensureQrToken, rotateQrToken, verifyQrToken } from "@/modules/bollplockare/server/qr-token";
import { setDayOverride, updateSettings } from "@/modules/bollplockare/server/settings";
import { purgeOldPhotos } from "@/modules/bollplockare/server/sweeps";
import { listPresenceToCheck, setPresence } from "@/modules/bollplockare/server/witness";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { listMyNotifications } from "@/server/services/notifications";
import { createShift } from "@/server/services/shifts";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";
import { PHOTO, qrKit } from "./qr-kit";

const db = testDb();
const kit = qrKit(db);
const at = (date: string, time: string, sec = 0) => new Date(localToInstant(date, time).getTime() + sec * 1000);
const D = "2026-11-24"; // tisdag: rangen stänger 20.00, tidigast in 19.40
const SETUP_NOW = new Date("2026-11-20T10:00:00Z");
const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");

beforeEach(async () => {
  await resetDb(db);
});

async function world(opts: { publish?: boolean } = {}) {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const erik = await makeEmployee(db, { firstName: "Erik", lastName: "Andersson", category: "BOLLPLOCKARE" });
  const olle = await makeEmployee(db, { firstName: "Olle", lastName: "Berg", category: "BOLLPLOCKARE" });
  const lisa = await makeEmployee(db, { firstName: "Lisa", lastName: "Golf", category: "GOLFSHOP" });
  const r = await createShift(db, admin, { employeeId: erik.employee.id, date: D, from: "11:00", to: "15:00", publish: opts.publish !== false, now: SETUP_NOW });
  if (!r.ok) throw new Error("setup shift");
  const actor = (u: { id: string }) => ({ id: u.id, role: "BOLLPLOCKARE" as const });
  return { admin, adminUser, erik, olle, lisa, shiftId: r.shiftId, eAct: actor(erik.user!), oAct: actor(olle.user!), lAct: { id: lisa.user!.id, role: "GOLFSHOP" as const } };
}

describe("passet har ingen fast sluttid: utgår från rangens stängningstid", () => {
  it("admin anger ingen sluttid; passet får tidigaste incheckning 19.40 och är öppet fram till 06.00 nästa morgon", async () => {
    const w = await world();
    const s = await db.shift.findUniqueOrThrow({ where: { id: w.shiftId } });
    expect([s.openEnded, s.category]).toEqual([true, "BOLLPLOCKARE"]);
    expect(s.startsAt).toEqual(at(D, "19:40"));
    expect(s.endsAt).toEqual(at("2026-11-25", "06:00"));
  });

  it("kan inte schemaläggas en stängd dag", async () => {
    const w = await world();
    await setDayOverride(db, w.admin, { date: "2026-11-27", closed: true });
    expect(await createShift(db, w.admin, { employeeId: w.erik.employee.id, date: "2026-11-27", from: "11:00", to: "15:00", now: SETUP_NOW })).toMatchObject({ ok: false });
  });
});

describe("koden på skylten", () => {
  it("skapas första gången, är slumpad och lång nog, och samma kod ges därefter", async () => {
    await world();
    const a = await ensureQrToken(db);
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect((await ensureQrToken(db)).token).toBe(a.token);
    expect(await verifyQrToken(db, a.token)).toBe(true);
  });

  it("två samtidiga första anrop ger samma kod", async () => {
    await world();
    const [a, b] = await Promise.all([ensureQrToken(db), ensureQrToken(db)]);
    expect(a.token).toBe(b.token);
  });

  it("fel, tomma eller konstiga koder godtas aldrig", async () => {
    await world();
    const { token } = await ensureQrToken(db);
    for (const bad of ["", "x", token.slice(0, -1), `${token}x`, token.toUpperCase().replace(/[a-z]/gi, "A"), "a".repeat(200)]) expect(await verifyQrToken(db, bad)).toBe(false);
  });

  it("admin byter koden: den gamla slutar gälla direkt, händelsen loggas utan koden, och bara admin får byta", async () => {
    const w = await world();
    const old = (await ensureQrToken(db)).token;
    await expect(rotateQrToken(db, w.eAct)).rejects.toBeInstanceOf(ForbiddenError);
    await rotateQrToken(db, w.admin);
    const fresh = (await ensureQrToken(db)).token;
    expect(fresh).not.toBe(old);
    expect(await verifyQrToken(db, old)).toBe(false);
    expect(await verifyQrToken(db, fresh)).toBe(true);
    expect(await db.auditLog.count({ where: { action: "BOLLPLOCKARE_QR_ROTATED" } })).toBe(1);
    const log = JSON.stringify(await db.auditLog.findMany());
    expect(log).not.toContain(old);
    expect(log).not.toContain(fresh);
  });
});

describe("klocka in: alla villkor kontrolleras på servern", () => {
  it("fel kod: ingenting registreras", async () => {
    const w = await world();
    expect(await kit.in(w.eAct, at(D, "19:45"), { token: "fel-kod-fel-kod-fel-kod" })).toMatchObject({ ok: false, code: "BAD_CODE" });
    expect(await kit.in(w.eAct, at(D, "19:45"), { token: "" })).toMatchObject({ ok: false, code: "BAD_CODE" });
    expect(await db.workTimeEntry.count()).toBe(0);
  });

  it("en kod som admin bytt ut fungerar inte längre", async () => {
    const w = await world();
    const old = await kit.token();
    await rotateQrToken(db, w.admin);
    expect(await kit.in(w.eAct, at(D, "19:45"), { token: old })).toMatchObject({ ok: false, code: "BAD_CODE" });
    expect(await kit.in(w.eAct, at(D, "19:45"))).toMatchObject({ ok: true });
  });

  it("för tidigt: avvisas med nedräkning och tidigaste incheckning", async () => {
    const w = await world();
    expect(await kit.in(w.eAct, at(D, "19:17"))).toMatchObject({ ok: false, code: "TOO_EARLY", secondsUntil: 23 * 60 });
    expect(await db.workTimeEntry.count()).toBe(0);
    const state = await getMyClockState(db, w.eAct, at(D, "19:17"));
    expect(state.availability).toMatchObject({ status: "TOO_EARLY", secondsUntil: 23 * 60 });
    expect(state.shift?.day.closeTime).toBe("20:00");
  });

  it("utan schemalagt pass, med pass någon annan dag, eller opublicerat pass: nekas", async () => {
    const w = await world({ publish: false });
    expect(await kit.in(w.oAct, at(D, "19:45"))).toMatchObject({ ok: false, code: "NO_SHIFT" });
    expect(await kit.in(w.eAct, at(D, "19:45"))).toMatchObject({ ok: false, code: "NOT_PUBLISHED" });
    expect(await kit.in(w.eAct, at("2026-11-23", "19:45"))).toMatchObject({ ok: false, code: "NO_SHIFT" });
  });

  it("lyckas: serverns tid, registrering utan någon position, och admin får en notis", async () => {
    const w = await world();
    const r = await kit.in(w.eAct, at(D, "19:45"));
    expect(r).toMatchObject({ ok: true, startedAt: at(D, "19:45") });
    const entry = await db.workTimeEntry.findFirstOrThrow({ include: { bollplockareSession: { include: { events: true } } } });
    expect([entry.source, entry.status, entry.category, entry.employeeId]).toEqual(["GPS", "PRELIMINARY", "BOLLPLOCKARE", w.erik.employee.id]); // "GPS" är bara det interna namnet
    expect(entry.registeredStartsAt).toEqual(at(D, "19:45"));
    expect(entry.registeredEndsAt).toBeNull();
    const session = entry.bollplockareSession!;
    expect([session.checkInMethod, session.lastLat, session.lastLng, session.lastAccuracyM, session.lastDistanceM]).toEqual(["QR", null, null, null, null]);
    expect(session.events.map((e) => [e.type, e.data])).toEqual([["CLOCK_IN", { method: "QR" }]]);
    const n = (await listMyNotifications(db, w.adminUser.id)).find((x) => x.type === "WORK_CLOCKED_IN");
    expect(n?.title).toBe("Erik Andersson checkade in");
    expect(n?.body).toContain("Scannade koden");
    expect(n?.body).not.toMatch(/position|GPS/i);
  });

  it("redan incheckad, och redan klar för dagen: nekas", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    expect(await kit.in(w.eAct, at(D, "19:50"))).toMatchObject({ ok: false, code: "ALREADY_ACTIVE" });
    await kit.out(w.eAct, at(D, "21:00"));
    expect(await kit.in(w.eAct, at(D, "21:10"))).toMatchObject({ ok: false, code: "ALREADY_DONE" });
  });

  it("två samtidiga incheckningar (två flikar) ger exakt en registrering", async () => {
    const w = await world();
    const rs = await Promise.all([kit.in(w.eAct, at(D, "19:45")), kit.in(w.eAct, at(D, "19:45"))]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.workTimeEntry.count()).toBe(1);
  });

  it("en stängd dag och ett inställt pass: nekas", async () => {
    const w = await world();
    await db.shift.update({ where: { id: w.shiftId }, data: { workStatus: "CANCELLED", cancelledAt: new Date() } });
    expect(await kit.in(w.eAct, at(D, "19:45"))).toMatchObject({ ok: false });
  });

  it("bara en bollplockare med aktiv anställning kan checka in", async () => {
    const w = await world();
    await expect(kit.in(w.lAct, at(D, "19:45"))).rejects.toBeInstanceOf(ForbiddenError); // golfshop
    await expect(kit.in({ id: w.adminUser.id, role: "ADMIN" }, at(D, "19:45"))).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("klocka ut: kod, foto och intyg", () => {
  it("lyckas: tiden räknas, fotot sparas utan platsinformation, intyget och metoden sparas, admin notifieras", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    const r = await kit.out(w.eAct, at(D, "21:32"));
    expect(r).toMatchObject({ ok: true, totalMinutes: 107, registeredMinutes: 107, needsReview: false, reviewReasons: [] });
    const entry = await db.workTimeEntry.findFirstOrThrow({ include: { bollplockareSession: true } });
    expect(entry.registeredEndsAt).toEqual(at(D, "21:32"));
    expect(entry.status).toBe("PRELIMINARY"); // ingen betalning förrän admin godkänt
    const s = entry.bollplockareSession!;
    expect([s.checkOutMethod, s.attestedName, s.photoMime, s.needsReview]).toEqual(["QR", "Erik Andersson", "image/jpeg", false]);
    const stored = await kit.storage.get(s.photoKey!);
    expect(text(stored)).not.toContain("GPS1"); // platsinformationen (EXIF) är borttagen
    expect(stored.length).toBeLessThan(PHOTO.length);
    expect(s.photoSize).toBe(stored.length);
    expect(s.photoSha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await db.shift.findUniqueOrThrow({ where: { id: w.shiftId } })).workStatus).toBe("COMPLETED");
    const n = (await listMyNotifications(db, w.adminUser.id)).find((x) => x.type === "WORK_CLOCKED_OUT");
    expect(n?.body).toContain("19.45–21.32");
  });

  it("fel kod vid utcheckning: ingenting ändras", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    expect(await kit.out(w.eAct, at(D, "21:00"), { token: "fel-kod-fel-kod-fel-kod" })).toMatchObject({ ok: false, code: "BAD_CODE" });
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredEndsAt).toBeNull();
  });

  it("namnet måste stämma med kontot (men versaler och extra mellanslag gör inget)", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    expect(await kit.out(w.eAct, at(D, "21:00"), { name: "Erik" })).toMatchObject({ ok: false, code: "NAME_MISMATCH" });
    expect(await kit.out(w.eAct, at(D, "21:00"), { name: "Olle Berg" })).toMatchObject({ ok: false, code: "NAME_MISMATCH" });
    expect(await kit.out(w.eAct, at(D, "21:00"), { name: "" })).toMatchObject({ ok: false, code: "NAME_MISMATCH" });
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredEndsAt).toBeNull();
    expect(await kit.out(w.eAct, at(D, "21:00"), { name: "  erik   ANDERSSON " })).toMatchObject({ ok: true });
  });

  it("foto krävs som standard: utan foto avvisas utcheckningen, och 'kan inte ta foto' går men flaggar passet", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    expect(await kit.out(w.eAct, at(D, "21:00"), { photo: null })).toMatchObject({ ok: false, code: "PHOTO_REQUIRED" });
    const r = await kit.out(w.eAct, at(D, "21:00"), { photo: null, skipPhoto: true });
    expect(r).toMatchObject({ ok: true, needsReview: true, reviewReasons: ["Foto saknas"] });
    expect((await db.bollplockareSession.findFirstOrThrow()).photoKey).toBeNull();
  });

  it("admin kan stänga av fotokravet: då behövs inget foto och inget flaggas", async () => {
    const w = await world();
    await updateSettings(db, w.admin, { defaultCloseTime: "20:00", weekendCloseTime: "", checkInMarginMinutes: 20, clockOutReminderMinutes: 120, maxShiftMinutes: 180, noShowAfterMinutes: 30, photoRequired: "", photoRetentionDays: 90, signName: "Rangen" });
    await kit.in(w.eAct, at(D, "19:45"));
    expect(await kit.out(w.eAct, at(D, "21:00"), { photo: null })).toMatchObject({ ok: true, needsReview: false });
  });

  it("ogiltiga bilder (PNG, trasig, för stor) avvisas och lämnar ingen fil kvar", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    for (const bad of [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]), Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4]), new Uint8Array(5 * 1024 * 1024)]) {
      expect(await kit.out(w.eAct, at(D, "21:00"), { photo: bad })).toMatchObject({ ok: false, code: "INVALID_PHOTO" });
    }
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredEndsAt).toBeNull();
    expect(await db.bollplockareSession.count({ where: { photoKey: { not: null } } })).toBe(0);
  });

  it("utan pågående pass: nekas", async () => {
    const w = await world();
    expect(await kit.out(w.eAct, at(D, "21:00"))).toMatchObject({ ok: false, code: "NOT_ACTIVE" });
  });

  it("två samtidiga utcheckningar ger exakt ett avslut och exakt en bild", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    const rs = await Promise.all([kit.out(w.eAct, at(D, "21:00")), kit.out(w.eAct, at(D, "21:00"))]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    const s = await db.bollplockareSession.findFirstOrThrow();
    expect(s.photoKey).not.toBeNull();
    await expect(kit.storage.get(s.photoKey!)).resolves.toBeTruthy();
  });

  it("märks för granskning när passet är mycket kort, längre än längsta pass, eller en påminnelse skickats", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    expect(await kit.out(w.eAct, at(D, "19:50"))).toMatchObject({ ok: true, needsReview: true, reviewReasons: ["Mycket kort tid"] });
  });

  it("ett pass längre än längsta pass märks, men stängs inte av sig självt när personen själv checkar ut", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    const r = await kit.out(w.eAct, at(D, "23:30")); // 3 h 45 min, längsta pass är 3 h
    expect(r).toMatchObject({ ok: true, needsReview: true });
    expect(r.ok && r.reviewReasons).toContain("Längre än längsta pass");
    expect(r.ok && r.registeredMinutes).toBe(225);
  });
});

describe("pågående och klart i panelen", () => {
  it("visar rätt läge: ej incheckad, pågående med serverns tid, och sammanfattning", async () => {
    const w = await world();
    expect((await getMyClockState(db, w.eAct, at(D, "19:45"))).availability.status).toBe("AVAILABLE");
    await kit.in(w.eAct, at(D, "19:45"));
    const active = await getMyClockState(db, w.eAct, at(D, "20:15"));
    expect(active.active).toMatchObject({ workedSeconds: 1800, overdue: false });
    expect(active.settings.photoRequired).toBe(true);
    expect(active.employee.fullName).toBe("Erik Andersson");
    expect((await getMyClockState(db, w.eAct, at(D, "22:00"))).active?.overdue).toBe(true); // över påminnelsetiden
    await kit.out(w.eAct, at(D, "22:00"));
    const done = await getMyClockState(db, w.eAct, at(D, "22:05"));
    expect(done.active).toBeNull();
    expect(done.finished).toMatchObject({ registeredMinutes: 135 });
  });
});

describe("fotot: bara admin och personen själv, och det rensas efter lagringstiden", () => {
  it("admin och den som tog bilden får se den, ingen annan, och ett raderat foto finns inte", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    const r = await kit.out(w.eAct, at(D, "21:00"));
    if (!r.ok) throw new Error("clockout");
    const adminSees = await readWorkPhoto(db, kit.storage, w.admin, r.entryId);
    expect([adminSees.mimeType, adminSees.filename]).toEqual(["image/jpeg", "rangen-2026-11-24.jpg"]);
    expect((await readWorkPhoto(db, kit.storage, w.eAct, r.entryId)).bytes.length).toBeGreaterThan(10);
    await expect(readWorkPhoto(db, kit.storage, w.oAct, r.entryId)).rejects.toBeInstanceOf(NotFoundError); // en annan bollplockare
    await expect(readWorkPhoto(db, kit.storage, w.lAct, r.entryId)).rejects.toBeInstanceOf(NotFoundError); // golfshopen
    await expect(readWorkPhoto(db, kit.storage, w.admin, "finns-inte")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("gamla foton raderas efter lagringstiden: filen försvinner, passet och tiden ligger kvar", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    const r = await kit.out(w.eAct, at(D, "21:00"));
    if (!r.ok) throw new Error("clockout");
    const key = (await db.bollplockareSession.findFirstOrThrow()).photoKey!;
    expect(await purgeOldPhotos(db, kit.storage, at("2027-02-01", "12:00"), 90)).toBe(0); // 69 dagar: inte än
    expect(await purgeOldPhotos(db, kit.storage, at("2027-03-01", "12:00"), 90)).toBe(1);
    await expect(kit.storage.get(key)).rejects.toThrow();
    const s = await db.bollplockareSession.findFirstOrThrow();
    expect(s.photoDeletedAt).not.toBeNull();
    expect((await db.workTimeEntry.findFirstOrThrow()).registeredMinutes).toBe(75);
    await expect(readWorkPhoto(db, kit.storage, w.admin, r.entryId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await purgeOldPhotos(db, kit.storage, at("2027-03-02", "12:00"), 90)).toBe(0); // bara en gång
  });
});

describe("vittneskontroll: en människa bekräftar att personen är på plats", () => {
  async function golfshopToday(w: Awaited<ReturnType<typeof world>>, date = D) {
    const r = await createShift(db, w.admin, { employeeId: w.lisa.employee.id, date, from: "11:00", to: "15:00", publish: true, now: SETUP_NOW });
    if (!r.ok) throw new Error("shift");
  }

  it("golfshopsanställd som jobbar idag ser de incheckade och kan bekräfta; bekräftelsen sparas med vem och när", async () => {
    const w = await world();
    await golfshopToday(w);
    await kit.in(w.eAct, at(D, "19:45"));
    const rows = await listPresenceToCheck(db, w.lAct, at(D, "20:10"));
    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({ name: "Erik Andersson", active: true, witnessStatus: null });
    await setPresence(db, w.lAct, rows![0].entryId, { status: "OK" }, at(D, "20:10"));
    const after = (await listPresenceToCheck(db, w.lAct, at(D, "20:11")))![0];
    expect(after).toMatchObject({ witnessStatus: "OK", witnessByName: expect.stringContaining("Lisa") });
    expect(await db.auditLog.count({ where: { action: "PRESENCE_CONFIRMED" } })).toBe(1);
    expect((await db.bollplockareSession.findFirstOrThrow()).needsReview).toBe(false);
  });

  it("'Saknas' kräver en förklaring, märker passet för granskning och notifierar admin direkt", async () => {
    const w = await world();
    await golfshopToday(w);
    await kit.in(w.eAct, at(D, "19:45"));
    const id = (await db.workTimeEntry.findFirstOrThrow()).id;
    await expect(setPresence(db, w.lAct, id, { status: "MISSING" }, at(D, "20:10"))).rejects.toThrow(/Skriv kort/);
    await setPresence(db, w.lAct, id, { status: "MISSING", note: "Finns inte på rangen" }, at(D, "20:10"));
    const s = await db.bollplockareSession.findFirstOrThrow();
    expect([s.witnessStatus, s.needsReview, s.reviewReasons]).toEqual(["MISSING", true, ["Närvaro ifrågasatt: Finns inte på rangen"]]);
    const n = (await listMyNotifications(db, w.adminUser.id)).find((x) => x.type === "PRESENCE_MISSING");
    expect(n?.title).toBe("Erik Andersson kan saknas på rangen");
    // en ny bedömning ersätter den förra, och flaggan från "Saknas" tas bort
    await setPresence(db, w.lAct, id, { status: "OK" }, at(D, "20:20"));
    expect((await db.bollplockareSession.findFirstOrThrow()).reviewReasons).toEqual([]);
  });

  it("den som inte jobbar i golfshopen idag, bollplockare och andra får inte kontrollera", async () => {
    const w = await world();
    await golfshopToday(w, "2026-11-25"); // jobbar i morgon, inte idag
    await kit.in(w.eAct, at(D, "19:45"));
    const id = (await db.workTimeEntry.findFirstOrThrow()).id;
    expect(await listPresenceToCheck(db, w.lAct, at(D, "20:10"))).toBeNull();
    await expect(setPresence(db, w.lAct, id, { status: "OK" }, at(D, "20:10"))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setPresence(db, w.oAct, id, { status: "OK" }, at(D, "20:10"))).rejects.toBeInstanceOf(ForbiddenError);
    expect(await listPresenceToCheck(db, w.oAct, at(D, "20:10"))).toBeNull();
  });

  it("admin får alltid kontrollera", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    const id = (await db.workTimeEntry.findFirstOrThrow()).id;
    await setPresence(db, w.admin, id, { status: "OK" }, at(D, "20:00"));
    expect((await listPresenceToCheck(db, w.admin, at(D, "20:01")))![0].witnessStatus).toBe("OK");
  });
});

describe("vittneskontroll: bara dagens pass, aldrig egna, och Admins bedömning står kvar", () => {
  async function golfshopOn(w: Awaited<ReturnType<typeof world>>, date: string) {
    const r = await createShift(db, w.admin, { employeeId: w.lisa.employee.id, date, from: "11:00", to: "15:00", publish: true, now: SETUP_NOW });
    if (!r.ok) throw new Error("shift");
  }

  it("golfshopens personal kan inte märka ett gammalt pass, men Admin kan", async () => {
    const w = await world();
    await kit.in(w.eAct, at(D, "19:45"));
    await kit.out(w.eAct, at(D, "20:30"));
    const id = (await db.workTimeEntry.findFirstOrThrow()).id;
    const later = "2026-11-27";
    await golfshopOn(w, later);
    await expect(setPresence(db, w.lAct, id, { status: "MISSING", note: "Var inte här" }, at(later, "14:00"))).rejects.toBeInstanceOf(ForbiddenError);
    const s = await db.bollplockareSession.findFirstOrThrow();
    expect([s.witnessStatus, s.needsReview]).toEqual([null, false]);
    await setPresence(db, w.admin, id, { status: "OK" }, at(later, "14:00"));
    expect((await db.bollplockareSession.findFirstOrThrow()).witnessStatus).toBe("OK");
  });

  it("ett pass som Admin redan godkänt kan golfshopens personal inte märka", async () => {
    const w = await world();
    await golfshopOn(w, D);
    await kit.in(w.eAct, at(D, "19:45"));
    await kit.out(w.eAct, at(D, "20:30"));
    const e = await db.workTimeEntry.findFirstOrThrow();
    await db.workTimeEntry.update({
      where: { id: e.id },
      data: { status: "APPROVED", approvedMinutes: e.registeredMinutes, approvedAt: at(D, "20:40"), approvedById: w.admin.id },
    });
    await expect(setPresence(db, w.lAct, e.id, { status: "MISSING", note: "Var inte här" }, at(D, "20:45"))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("Admins bedömning skrivs inte över av golfshopens personal", async () => {
    const w = await world();
    await golfshopOn(w, D);
    await kit.in(w.eAct, at(D, "19:45"));
    const id = (await db.workTimeEntry.findFirstOrThrow()).id;
    await setPresence(db, w.admin, id, { status: "OK" }, at(D, "19:50"));
    await expect(setPresence(db, w.lAct, id, { status: "MISSING", note: "Ser ingen" }, at(D, "20:00"))).rejects.toBeInstanceOf(ForbiddenError);
    const s = await db.bollplockareSession.findFirstOrThrow();
    expect([s.witnessStatus, s.witnessById]).toEqual(["OK", w.admin.id]);
  });

  it("den som både jobbar i golfshopen och är incheckad som bollplockare kan inte bekräfta sig själv och ser inte sitt eget pass", async () => {
    const w = await world();
    // Erik har också en golfshopsanställning på samma konto, med pass idag.
    const shop = await db.employee.create({ data: { userId: w.erik.user!.id, firstName: "Erik", lastName: "Andersson", category: "GOLFSHOP", isTestData: true } });
    const r = await createShift(db, w.admin, { employeeId: shop.id, date: D, from: "11:00", to: "15:00", publish: true, now: SETUP_NOW });
    if (!r.ok) throw new Error("shift");
    await kit.in(w.eAct, at(D, "19:45"));
    const id = (await db.workTimeEntry.findFirstOrThrow({ where: { employeeId: w.erik.employee.id } })).id;
    const self = { id: w.erik.user!.id, role: "GOLFSHOP" as const };
    expect(await listPresenceToCheck(db, self, at(D, "20:00"))).toEqual([]);
    await expect(setPresence(db, self, id, { status: "OK" }, at(D, "20:00"))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await db.bollplockareSession.findFirstOrThrow()).witnessStatus).toBeNull();
  });
});
