import { beforeEach, describe, expect, it } from "vitest";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { deleteMessage, getChannelView, listChannels, listDirectTargets, openDirect, sendMessage, setPinned } from "@/server/services/chat";
import { listMyNotifications } from "@/server/services/notifications";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const T = (min: number) => new Date(Date.UTC(2026, 11, 2, 12, min));

beforeEach(async () => {
  await resetDb(db);
});

async function world() {
  const adminUser = await makeAdmin(db, "Adam");
  const ada = await makeEmployee(db, { firstName: "Ada", lastName: "Shop", category: "GOLFSHOP" });
  const bo = await makeEmployee(db, { firstName: "Bo", lastName: "Boll", category: "BOLLPLOCKARE" });
  return {
    admin: { userId: adminUser.id, isAdmin: true, categories: [] },
    ada: { userId: ada.user!.id, isAdmin: false, categories: ["GOLFSHOP" as const] },
    bo: { userId: bo.user!.id, isAdmin: false, categories: ["BOLLPLOCKARE" as const] },
  };
}

describe("chatt", () => {
  it("grupperna finns från start och var och en ser bara sina", async () => {
    const w = await world();
    expect((await listChannels(db, w.admin)).map((c) => c.title)).toEqual(["Alla", "Golfshop", "Bollplockare", "Admin"]);
    expect((await listChannels(db, w.ada)).map((c) => c.title)).toEqual(["Alla", "Golfshop"]);
    await expect(getChannelView(db, w.ada, "chat-bollplockare")).rejects.toBeInstanceOf(NotFoundError);
    await expect(sendMessage(db, w.bo, "chat-admin", "hej")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("gruppmeddelanden ger olästa men ingen notis; fästa meddelanden ger notis till alla i gruppen", async () => {
    const w = await world();
    const id = await sendMessage(db, w.admin, "chat-alla", "Personalmöte på fredag kl 17", T(0));
    expect((await listChannels(db, w.ada))[0]).toMatchObject({ unread: 1, lastPreview: "Personalmöte på fredag kl 17" });
    expect(await listMyNotifications(db, w.ada.userId)).toHaveLength(0);
    await getChannelView(db, w.ada, "chat-alla", T(1));
    expect((await listChannels(db, w.ada))[0].unread).toBe(0);
    await expect(setPinned(db, w.ada, id, true)).rejects.toBeInstanceOf(ForbiddenError);
    await setPinned(db, w.admin, id, true, T(2));
    expect((await listMyNotifications(db, w.ada.userId))[0]).toMatchObject({ type: "CHAT_PINNED", title: "Viktigt i Alla", linkPath: "/golfshop/chatt?k=chat-alla" });
    expect((await listMyNotifications(db, w.bo.userId))[0].linkPath).toBe("/bollplockare/chatt?k=chat-alla");
    expect((await getChannelView(db, w.bo, "chat-alla")).pinned).toHaveLength(1);
  });

  it("direktchatt med Admin: en per par, notis till mottagaren, personal kan inte skriva privat med varandra", async () => {
    const w = await world();
    expect((await listDirectTargets(db, w.ada)).map((t) => t.name)).toEqual(["Adam"]);
    await expect(openDirect(db, w.ada, w.bo.userId)).rejects.toBeInstanceOf(ForbiddenError);
    const c1 = await openDirect(db, w.ada, w.admin.userId);
    expect(await openDirect(db, w.admin, w.ada.userId)).toBe(c1);
    await sendMessage(db, w.ada, c1, "Kan jag gå 15 på lördag?", T(3));
    expect((await listMyNotifications(db, w.admin.userId))[0]).toMatchObject({ type: "CHAT_DIRECT_MESSAGE", title: "Meddelande från Ada Shop", linkPath: `/admin/chatt?k=${c1}` });
    expect((await listChannels(db, w.admin)).find((c) => c.id === c1)).toMatchObject({ title: "Ada Shop", unread: 1 });
    await expect(getChannelView(db, w.bo, c1)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("ta bort: eget eller som Admin (loggas), texten töms", async () => {
    const w = await world();
    const mine = await sendMessage(db, w.ada, "chat-golfshop", "fel chatt", T(4));
    const other = await sendMessage(db, w.ada, "chat-golfshop", "olämpligt", T(5));
    await expect(deleteMessage(db, { ...w.ada, userId: w.bo.userId, categories: ["GOLFSHOP"] }, mine)).rejects.toBeInstanceOf(ForbiddenError);
    await deleteMessage(db, w.ada, mine, T(6));
    await deleteMessage(db, w.admin, other, T(7));
    const v = await getChannelView(db, w.ada, "chat-golfshop");
    expect(v.messages.map((m) => [m.deleted, m.body])).toEqual([[true, ""], [true, ""]]);
    expect(await db.auditLog.count({ where: { action: "CHAT_MESSAGE_REMOVED" } })).toBe(1);
    await expect(sendMessage(db, w.ada, "chat-golfshop", "   ")).rejects.toBeInstanceOf(ValidationError);
  });

  it("högst 20 meddelanden per minut och person", async () => {
    const w = await world();
    for (let i = 0; i < 20; i++) await sendMessage(db, w.ada, "chat-golfshop", `m${i}`, new Date(T(10).getTime() + i * 1000));
    await expect(sendMessage(db, w.ada, "chat-golfshop", "en till", new Date(T(10).getTime() + 21_000))).rejects.toThrow(/för många/);
    await sendMessage(db, w.ada, "chat-golfshop", "senare", T(12));
  });

  it("direktchatt stängs när ingen längre är admin eller mottagaren inte är aktiv (kontrolleras vid varje meddelande)", async () => {
    const w = await world();
    const c = await openDirect(db, w.admin, w.bo.userId);
    await sendMessage(db, w.admin, c, "Hej Bo", T(20));
    expect((await getChannelView(db, w.bo, c)).readOnly).toBeNull();
    // Adam tas bort som admin men är kvar som anställd: Bo och Adam får inte fortsätta skriva privat.
    await db.user.update({ where: { id: w.admin.userId }, data: { role: "GOLFSHOP" } });
    await db.employee.create({ data: { userId: w.admin.userId, firstName: "Adam", lastName: "Ex", category: "GOLFSHOP", isTestData: true } });
    const adamAsStaff = { userId: w.admin.userId, isAdmin: false, categories: ["GOLFSHOP" as const] };
    await expect(sendMessage(db, w.bo, c, "Hej igen", T(21))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(sendMessage(db, adamAsStaff, c, "Hej igen", T(21))).rejects.toThrow(/ingen av er längre är Admin/);
    expect((await getChannelView(db, w.bo, c)).readOnly).toMatch(/ingen av er längre är Admin/);
    expect(await db.chatMessage.count({ where: { channelId: c } })).toBe(1);

    // Admin skriver till en inaktiverad person: stoppas, och ingen notis skapas.
    const admin2 = await makeAdmin(db, "Eva");
    const eva = { userId: admin2.id, isAdmin: true, categories: [] };
    const c2 = await openDirect(db, eva, w.ada.userId);
    await db.user.update({ where: { id: w.ada.userId }, data: { isActive: false } });
    await expect(sendMessage(db, eva, c2, "Hej Ada", T(22))).rejects.toThrow(/inte längre är aktiv/);
    expect(await db.notification.count({ where: { userId: w.ada.userId, type: "CHAT_DIRECT_MESSAGE" } })).toBe(0);
  });

  it("fäst meddelande i direktchatt ger ingen notis till den vars anställning avslutats", async () => {
    const w = await world();
    const c = await openDirect(db, w.admin, w.bo.userId);
    const id = await sendMessage(db, w.admin, c, "Viktigt", T(30));
    await db.employee.updateMany({ where: { userId: w.bo.userId }, data: { status: "INACTIVE" } });
    await setPinned(db, w.admin, id, true, T(31));
    expect(await db.notification.count({ where: { userId: w.bo.userId, type: "CHAT_PINNED" } })).toBe(0);
  });
});
