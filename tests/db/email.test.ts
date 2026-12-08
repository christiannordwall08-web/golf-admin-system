import { beforeEach, describe, expect, it } from "vitest";
import type { EmailMessage } from "@/domain/email";
import { deliverPendingEmails } from "@/server/services/email";
import { notify } from "@/server/services/notifications";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-12-07T12:00:00Z");
const APP = "https://golf.example.se/";

beforeEach(async () => {
  await resetDb(db);
});

describe("mejl om nytt schema", () => {
  it("mejlar varje publicerad-notis en gång, med personens förnamn och en länk som kräver inloggning", async () => {
    const ada = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    await notify(db, { userIds: [ada.user!.id], type: "SCHEDULE_PUBLISHED", title: "Nytt schema för december 2026: 3 pass publicerade", body: "Se ditt schema.", at: new Date(NOW.getTime() - 60_000) });
    const sent: { to: string; message: EmailMessage }[] = [];
    const send = async (to: string, message: EmailMessage) => {
      sent.push({ to, message });
    };
    expect(await deliverPendingEmails(db, send, APP, NOW)).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(sent[0].to).toBe(ada.user!.email);
    expect(sent[0].message.text).toContain("Hej Ada,");
    expect(sent[0].message.text).toMatch(/https:\/\/golf\.example\.se\/notiser\/[a-z0-9]+/);
    // Andra körningen skickar inget nytt.
    expect(await deliverPendingEmails(db, send, APP, NOW)).toEqual({ sent: 0, failed: 0, skipped: 0 });
    expect(sent).toHaveLength(1);
  });

  it("mejlar inte andra notistyper, gamla notiser eller inaktiva användare", async () => {
    const admin = await makeAdmin(db, "Adam");
    const ada = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    const bo = await makeEmployee(db, { firstName: "Bo", lastName: "B" });
    await notify(db, { userIds: [admin.id], type: "WORK_CLOCKED_IN", title: "Incheckning", at: NOW });
    await notify(db, { userIds: [ada.user!.id], type: "OPEN_SHIFT_POSTED", title: "Ledigt pass", at: NOW });
    await notify(db, { userIds: [ada.user!.id], type: "SCHEDULE_PUBLISHED", title: "Gammalt schema", at: new Date(NOW.getTime() - 30 * 3_600_000) });
    await notify(db, { userIds: [bo.user!.id], type: "SCHEDULE_PUBLISHED", title: "Nytt schema", at: NOW });
    await db.user.update({ where: { id: bo.user!.id }, data: { isActive: false } });
    const sent: string[] = [];
    const send = async (to: string) => {
      sent.push(to);
    };
    expect(await deliverPendingEmails(db, send, APP, NOW)).toEqual({ sent: 0, failed: 0, skipped: 1 });
    expect(sent).toEqual([]);
  });

  it("släpper notisen när utskicket misslyckas, så att nästa kontroll försöker igen", async () => {
    const ada = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    await notify(db, { userIds: [ada.user!.id], type: "SCHEDULE_PUBLISHED", title: "Nytt schema", at: NOW });
    const broken = async () => {
      throw new Error("SMTP nere");
    };
    expect(await deliverPendingEmails(db, broken, APP, NOW)).toEqual({ sent: 0, failed: 1, skipped: 0 });
    const ok = async () => undefined;
    expect(await deliverPendingEmails(db, ok, APP, NOW)).toEqual({ sent: 1, failed: 0, skipped: 0 });
  });
});
