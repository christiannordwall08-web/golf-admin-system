import { beforeEach, describe, expect, it } from "vitest";
import type { PushPayload } from "@/domain/push";
import { ValidationError } from "@/server/errors";
import { notify } from "@/server/services/notifications";
import { deliverPendingPush, listMyPushDevices, removePushSubscription, savePushSubscription } from "@/server/services/push";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-12-02T12:00:00Z");
const keys = { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") };
const sub = (n: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys });

beforeEach(async () => {
  await resetDb(db);
});

describe("pushnotiser", () => {
  it("sparar per enhet, flyttar enheten vid kontobyte och vägrar okända tjänster", async () => {
    const a = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    const b = await makeEmployee(db, { firstName: "Bo", lastName: "B" });
    await savePushSubscription(db, a.user!.id, sub("x"), "Mozilla/5.0 (iPhone)");
    await savePushSubscription(db, b.user!.id, sub("x"), "Mozilla/5.0 (iPhone)");
    expect(await listMyPushDevices(db, a.user!.id)).toHaveLength(0);
    expect((await listMyPushDevices(db, b.user!.id))[0].label).toBe("iPhone");
    await expect(savePushSubscription(db, a.user!.id, { endpoint: "https://evil.example/x", keys }, null)).rejects.toBeInstanceOf(ValidationError);
    await removePushSubscription(db, a.user!.id, sub("x").endpoint); // en annans enhet kan inte tas bort
    expect(await listMyPushDevices(db, b.user!.id)).toHaveLength(1);
  });

  it("skickar varje notis en gång, hoppar över rutinhändelser och gamla notiser, tar bort döda enheter", async () => {
    const admin = await makeAdmin(db, "Adam");
    const ada = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    await savePushSubscription(db, ada.user!.id, sub("live"), null);
    await savePushSubscription(db, ada.user!.id, sub("dead"), null);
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
});
