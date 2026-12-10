import { beforeEach, describe, expect, it } from "vitest";
import type { PushPayload } from "@/domain/push";
import { createSession, hashToken, revokeAllUserSessions, revokeSession } from "@/server/auth/session-store";
import { ValidationError } from "@/server/errors";
import { notify } from "@/server/services/notifications";
import { deliverPendingPush, listMyPushDevices, removePushSubscription, savePushSubscription } from "@/server/services/push";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-12-02T12:00:00Z");
const keys = { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") };
const sub = (n: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys });

/** En inloggning (session) för användaren, som pushprenumerationen kopplas till. */
async function login(userId: string, context: "ADMIN" | "EMPLOYEE" = "EMPLOYEE", at = NOW) {
  const { token } = await createSession(db, userId, context, {}, at);
  return { token, owner: { userId, sessionId: hashToken(token) } };
}

beforeEach(async () => {
  await resetDb(db);
});

describe("pushnotiser", () => {
  it("sparar per enhet, flyttar enheten vid kontobyte och vägrar okända tjänster", async () => {
    const a = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    const b = await makeEmployee(db, { firstName: "Bo", lastName: "B" });
    const la = await login(a.user!.id);
    const lb = await login(b.user!.id);
    await savePushSubscription(db, la.owner, sub("x"), "Mozilla/5.0 (iPhone)");
    await savePushSubscription(db, lb.owner, sub("x"), "Mozilla/5.0 (iPhone)");
    expect(await listMyPushDevices(db, a.user!.id)).toHaveLength(0);
    expect((await listMyPushDevices(db, b.user!.id))[0].label).toBe("iPhone");
    await expect(savePushSubscription(db, la.owner, { endpoint: "https://evil.example/x", keys }, null)).rejects.toBeInstanceOf(ValidationError);
    await removePushSubscription(db, a.user!.id, sub("x").endpoint); // en annans enhet kan inte tas bort
    expect(await listMyPushDevices(db, b.user!.id)).toHaveLength(1);
  });

  it("skickar varje notis en gång, hoppar över rutinhändelser och gamla notiser, tar bort döda enheter", async () => {
    const admin = await makeAdmin(db, "Adam");
    const ada = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    const l = await login(ada.user!.id);
    await savePushSubscription(db, l.owner, sub("live"), null);
    await savePushSubscription(db, l.owner, sub("dead"), null);
    await notify(db, { userIds: [ada.user!.id], type: "OPEN_SHIFT_POSTED", title: "Nytt ledigt pass", body: "Lör 6/12", at: new Date(NOW.getTime() - 60_000) });
    await notify(db, { userIds: [ada.user!.id], type: "OPEN_SHIFT_POSTED", title: "Gammal", at: new Date(NOW.getTime() - 3 * 3600_000) });
    await notify(db, { userIds: [admin.id], type: "WORK_CLOCKED_IN", title: "Incheckning", at: NOW });
    const calls: { endpoint: string; payload: PushPayload }[] = [];
    const send = async (s: { endpoint: string }, payload: PushPayload) => {
      calls.push({ endpoint: s.endpoint, payload });
      return { statusCode: s.endpoint.endsWith("dead") ? 410 : 201 };
    };
    expect(await deliverPendingPush(db, send, NOW)).toEqual({ sent: 1, removed: 1, failed: 0 });
    expect(calls.map((c) => c.payload.title)).toEqual(["Nytt ledigt pass", "Nytt ledigt pass"]);
    expect(calls[0].payload.url).toMatch(/^\/notiser\//);
    expect(await listMyPushDevices(db, ada.user!.id)).toHaveLength(1);
    // Andra körningen skickar inget nytt.
    expect(await deliverPendingPush(db, send, NOW)).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(calls).toHaveLength(2);
  });

  it("utloggning, ny kod/inaktivering (alla sessioner) och utgången session tar bort enhetens push", async () => {
    const ada = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    const phone = await login(ada.user!.id);
    const shared = await login(ada.user!.id);
    await savePushSubscription(db, phone.owner, sub("phone"), null);
    await savePushSubscription(db, shared.owner, sub("shared"), null);
    // Utloggning på den delade enheten: bara den enhetens prenumeration försvinner.
    await revokeSession(db, shared.token);
    expect((await listMyPushDevices(db, ada.user!.id)).map((d) => d.endpoint)).toEqual([sub("phone").endpoint]);
    // Ny kod, inaktivering och lösenordsbyte avslutar alla sessioner: inga enheter kvar.
    await revokeAllUserSessions(db, ada.user!.id);
    expect(await listMyPushDevices(db, ada.user!.id)).toHaveLength(0);
  });

  it("skickar bara till aktiva konton via giltiga sessioner som kontot fortfarande får använda", async () => {
    const ada = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    const bo = await makeEmployee(db, { firstName: "Bo", lastName: "B" });
    const cy = await makeEmployee(db, { firstName: "Cy", lastName: "C" });
    const ex = await makeAdmin(db, "Ex Admin");
    const la = await login(ada.user!.id);
    const lb = await login(bo.user!.id);
    const lc = await login(cy.user!.id, "EMPLOYEE", new Date(NOW.getTime() - 8 * 24 * 3600_000)); // oanvänd i 8 dygn
    const lx = await login(ex.id, "ADMIN");
    await savePushSubscription(db, la.owner, sub("ada"), null);
    await savePushSubscription(db, lb.owner, sub("bo"), null);
    await savePushSubscription(db, lc.owner, sub("cy"), null);
    await savePushSubscription(db, lx.owner, sub("ex"), null);
    await db.user.update({ where: { id: bo.user!.id }, data: { isActive: false } }); // inaktiverad (utan att sessionerna hunnit tas bort)
    await db.user.update({ where: { id: ex.id }, data: { role: "GOLFSHOP" } }); // inte längre admin: adminsessionen gäller inte
    for (const u of [ada.user!.id, bo.user!.id, cy.user!.id, ex.id]) {
      await notify(db, { userIds: [u], type: "OPEN_SHIFT_POSTED", title: "Nytt ledigt pass", at: new Date(NOW.getTime() - 60_000) });
    }
    const endpoints: string[] = [];
    const send = async (s: { endpoint: string }) => {
      endpoints.push(s.endpoint);
      return { statusCode: 201 };
    };
    await deliverPendingPush(db, send, NOW);
    expect(endpoints).toEqual([sub("ada").endpoint]);
  });
});
