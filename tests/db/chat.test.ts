import { beforeEach, describe, expect, it } from "vitest";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { chatPollSignature, countUnreadChat, deleteMessage, getChannelView, listChannels, listDirectTargets, openDirect, sendMessage, setPinned } from "@/server/services/chat";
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

  it("omläsning skriver inte (polling), olästa räknas rätt och nya meddelanden markeras vid nästa visning", async () => {
    const w = await world();
    await sendMessage(db, w.admin, "chat-alla", "Hej", T(0));
    expect(await countUnreadChat(db, w.ada)).toBe(1);
    expect(await countUnreadChat(db, w.admin)).toBe(0);
    await getChannelView(db, w.ada, "chat-alla", T(1));
    const read = () => db.chatReadState.findUniqueOrThrow({ where: { channelId_userId: { channelId: "chat-alla", userId: w.ada.userId } } });
    const first = await read();
    await getChannelView(db, w.ada, "chat-alla", T(5)); // oförändrat: ingen skrivning
    expect((await read()).lastReadAt).toEqual(first.lastReadAt);
    expect(await countUnreadChat(db, w.ada)).toBe(0);
    await sendMessage(db, w.admin, "chat-alla", "Igen", T(6));
    expect(await countUnreadChat(db, w.ada)).toBe(1);
    await getChannelView(db, w.ada, "chat-alla", T(7));
    expect((await read()).lastReadAt).toEqual(T(7));
    expect(await countUnreadChat(db, w.ada)).toBe(0);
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

  it("pollningens fingeravtryck ändras bara när något nytt hänt, och skriver aldrig", async () => {
    const w = await world();
    const s0 = await chatPollSignature(db, w.ada, "chat-golfshop");
    expect(await chatPollSignature(db, w.ada, "chat-golfshop")).toBe(s0);
    const id = await sendMessage(db, w.admin, "chat-golfshop", "hej", T(20));
    const s1 = await chatPollSignature(db, w.ada, "chat-golfshop");
    expect(s1).not.toBe(s0);
    // att öppna chatten (markerar som läst) ändrar inte fingeravtrycket för den chatten
    await getChannelView(db, w.ada, "chat-golfshop", T(21));
    expect(await chatPollSignature(db, w.ada, "chat-golfshop")).toBe(s1);
    // nytt i en annan chatt syns
    await sendMessage(db, w.admin, "chat-alla", "alla", T(22));
    const s2 = await chatPollSignature(db, w.ada, "chat-golfshop");
    expect(s2).not.toBe(s1);
    // fästa och borttagna syns
    await setPinned(db, w.admin, id, true, T(23));
    const s3 = await chatPollSignature(db, w.ada, "chat-golfshop");
    expect(s3).not.toBe(s2);
    await deleteMessage(db, w.admin, id, T(24));
    expect(await chatPollSignature(db, w.ada, "chat-golfshop")).not.toBe(s3);
    // en chatt man inte ser avslöjar inget
    expect(await chatPollSignature(db, w.ada, "chat-bollplockare")).not.toContain("bollplockare");
  });
});
