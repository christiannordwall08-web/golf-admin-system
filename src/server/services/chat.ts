import { type ChatAudience, type ChatViewer, canDeleteMessage, canPin, canSeeChannel, canSeeGroup, canStartDirect, chatPathFor, directPair, normalizeMessage, preview } from "@/domain/chat";
import type { WorkCategory } from "@/domain/roles";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import { notify } from "./notifications";
import { avatarUrl } from "./profile";

/**
 * Chatt mellan personal och Admin. Alla frågor avgränsas med den inloggade (viewer) och reglerna i src/domain/chat.ts.
 * Namn kommer alltid från personalregistret. Meddelanden skickas inte ut ur systemet; notis skickas för direktmeddelanden
 * och fästa meddelanden (inte för varje gruppmeddelande, det blir brus).
 */
export const CHAT_RATE_PER_MINUTE = 20;

const DEFAULT_GROUPS: { id: string; name: string; audience: ChatAudience }[] = [
  { id: "chat-alla", name: "Alla", audience: "ALL" },
  { id: "chat-golfshop", name: "Golfshop", audience: "GOLFSHOP" },
  { id: "chat-bollplockare", name: "Bollplockare", audience: "BOLLPLOCKARE" },
  { id: "chat-admin", name: "Admin", audience: "ADMINS" },
];

export async function ensureDefaultChannels(db: DbClient): Promise<void> {
  await db.chatChannel.createMany({ data: DEFAULT_GROUPS.map((g) => ({ ...g, kind: "GROUP" as const })), skipDuplicates: true });
}

type UserForName = { id: string; name: string | null; email: string; avatarKey: string | null; avatarUpdatedAt: Date | null; employees: { firstName: string; lastName: string }[] };
const userSelect = { id: true, name: true, email: true, avatarKey: true, avatarUpdatedAt: true, employees: { select: { firstName: true, lastName: true }, take: 1, orderBy: { createdAt: "asc" as const } } } as const;
const nameOf = (u: UserForName) => (u.employees[0] ? fullName(u.employees[0]) : (u.name ?? u.email));

export type ChannelListItem = {
  id: string;
  kind: "GROUP" | "DIRECT";
  title: string;
  avatarUrl: string | null;
  lastMessageAt: Date | null;
  lastPreview: string | null;
  unread: number;
};

async function readStates(db: DbClient, userId: string, ids: string[]) {
  const rows = await db.chatReadState.findMany({ where: { userId, channelId: { in: ids } }, select: { channelId: true, lastReadAt: true } });
  return new Map(rows.map((r) => [r.channelId, r.lastReadAt]));
}

/** Olästa per kanal i EN fråga (andras, ej borttagna meddelanden efter senaste läsning). Kanaler utan olästa saknas i svaret. */
async function unreadByChannel(db: DbClient, viewer: ChatViewer, channelIds: string[]): Promise<Map<string, number>> {
  if (channelIds.length === 0) return new Map();
  const reads = await readStates(db, viewer.userId, channelIds);
  const groups = await db.chatMessage.groupBy({
    by: ["channelId"],
    where: {
      deletedAt: null,
      authorId: { not: viewer.userId },
      OR: channelIds.map((id) => {
        const since = reads.get(id);
        return since ? { channelId: id, createdAt: { gt: since } } : { channelId: id };
      }),
    },
    _count: { _all: true },
  });
  return new Map(groups.map((g) => [g.channelId, g._count._all]));
}

const channelWhere = (viewer: ChatViewer) => ({ OR: [{ kind: "GROUP" as const }, { userAId: viewer.userId }, { userBId: viewer.userId }] });

export async function listChannels(db: DbClient, viewer: ChatViewer): Promise<ChannelListItem[]> {
  const select = { id: true, kind: true, name: true, audience: true, userAId: true, userBId: true, lastMessageAt: true, userA: { select: userSelect }, userB: { select: userSelect } } as const;
  let all = await db.chatChannel.findMany({ where: channelWhere(viewer), select });
  // Grupperna skapas av migrationen: skriv bara (och läs om) om någon saknas, aldrig vid vanlig visning.
  if (DEFAULT_GROUPS.some((g) => !all.some((c) => c.id === g.id))) {
    await ensureDefaultChannels(db);
    all = await db.chatChannel.findMany({ where: channelWhere(viewer), select });
  }
  const visible = all.filter((c) => (c.kind === "GROUP" ? canSeeGroup(viewer, c.audience!) : true));
  const ids = visible.map((c) => c.id);
  const unread = await unreadByChannel(db, viewer, ids);
  // Senaste meddelandet: i regel det som kanalens lastMessageAt pekar på (en fråga för alla). Är det borttaget slår vi upp föregående för just den kanalen.
  const withMessages = visible.filter((c) => c.lastMessageAt);
  const latest = withMessages.length
    ? await db.chatMessage.findMany({
        where: { deletedAt: null, OR: withMessages.map((c) => ({ channelId: c.id, createdAt: c.lastMessageAt! })) },
        orderBy: { createdAt: "desc" },
        select: { channelId: true, body: true },
      })
    : [];
  const lastBody = new Map<string, string>();
  for (const m of latest) if (!lastBody.has(m.channelId)) lastBody.set(m.channelId, m.body);
  for (const c of withMessages) {
    if (lastBody.has(c.id)) continue;
    const last = await db.chatMessage.findFirst({ where: { channelId: c.id, deletedAt: null }, orderBy: { createdAt: "desc" }, select: { body: true } });
    if (last) lastBody.set(c.id, last.body);
  }
  const items: ChannelListItem[] = visible.map((c) => {
    const other = c.kind === "DIRECT" ? (c.userAId === viewer.userId ? c.userB : c.userA) : null;
    const body = lastBody.get(c.id);
    return {
      id: c.id,
      kind: c.kind,
      title: other ? nameOf(other) : c.name!,
      avatarUrl: other ? avatarUrl(other) : null,
      lastMessageAt: c.lastMessageAt,
      lastPreview: body !== undefined ? preview(body) : null,
      unread: unread.get(c.id) ?? 0,
    };
  });
  // Grupperna först i fast ordning, sedan direktchattar med senaste överst.
  const order = (id: string) => DEFAULT_GROUPS.findIndex((g) => g.id === id);
  return items.sort((a, b) =>
    a.kind !== b.kind ? (a.kind === "GROUP" ? -1 : 1) : a.kind === "GROUP" ? order(a.id) - order(b.id) : (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0),
  );
}

/** Antal olästa i alla synliga chattar: två frågor, utan namn, avatarer eller skrivning. */
export async function countUnreadChat(db: DbClient, viewer: ChatViewer): Promise<number> {
  const channels = await db.chatChannel.findMany({ where: channelWhere(viewer), select: { id: true, kind: true, audience: true } });
  const ids = channels.filter((c) => (c.kind === "GROUP" ? canSeeGroup(viewer, c.audience!) : true)).map((c) => c.id);
  let total = 0;
  for (const n of (await unreadByChannel(db, viewer, ids)).values()) total += n;
  return total;
}

/**
 * Ett kort "fingeravtryck" av det som syns på chattsidan: kanalernas senaste meddelande, olästa i de andra chattarna och
 * den valda chattens antal, senaste, borttagna och fästa meddelanden. Några enkla frågor utan namn och utan skrivning.
 * Klienten hämtar det med jämna mellanrum och laddar om sidan bara när det ändrats. Olästa i den valda chatten ingår inte
 * (öppnandet markerar den som läst och skulle annars ge en onödig extra omladdning).
 */
export async function chatPollSignature(db: DbClient, viewer: ChatViewer, channelId?: string): Promise<string> {
  const channels = await db.chatChannel.findMany({ where: channelWhere(viewer), select: { id: true, kind: true, audience: true, lastMessageAt: true }, orderBy: { id: "asc" } });
  const visible = channels.filter((c) => (c.kind === "GROUP" ? canSeeGroup(viewer, c.audience!) : true));
  const current = channelId && visible.some((c) => c.id === channelId) ? channelId : null;
  const others = (await unreadByChannel(db, viewer, visible.map((c) => c.id).filter((id) => id !== current)));
  let unreadOthers = 0;
  for (const n of others.values()) unreadOthers += n;
  let selected = "-";
  if (current) {
    const [agg, deleted, pinned] = await Promise.all([
      db.chatMessage.aggregate({ where: { channelId: current }, _count: { _all: true }, _max: { createdAt: true } }),
      db.chatMessage.count({ where: { channelId: current, deletedAt: { not: null } } }),
      db.chatMessage.count({ where: { channelId: current, pinnedAt: { not: null }, deletedAt: null } }),
    ]);
    selected = `${agg._count._all}.${agg._max.createdAt?.getTime() ?? 0}.${deleted}.${pinned}`;
  }
  return `${visible.map((c) => `${c.id}:${c.lastMessageAt?.getTime() ?? 0}`).join(",")}|${unreadOthers}|${selected}`;
}

async function loadChannel(db: DbClient, viewer: ChatViewer, channelId: string) {
  // Grupperna skapas av migrationen, men återskapas här om de saknas (t.ex. i en tömd testdatabas).
  const select = { id: true, kind: true, name: true, audience: true, userAId: true, userBId: true } as const;
  let c = await db.chatChannel.findUnique({ where: { id: channelId }, select });
  if (!c && DEFAULT_GROUPS.some((g) => g.id === channelId)) {
    await ensureDefaultChannels(db); // skriver bara när gruppen faktiskt saknas
    c = await db.chatChannel.findUnique({ where: { id: channelId }, select });
  }
  const access = c && (c.kind === "GROUP" ? { kind: "GROUP" as const, audience: c.audience! } : { kind: "DIRECT" as const, userAId: c.userAId!, userBId: c.userBId! });
  if (!c || !access || !canSeeChannel(viewer, access)) throw new NotFoundError("Chatten finns inte.");
  return c;
}

export type ChatMessageRow = {
  id: string;
  authorId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  body: string;
  createdAt: Date;
  deleted: boolean;
  pinned: boolean;
  mine: boolean;
  canDelete: boolean;
};

/** En chatt med de senaste meddelandena (äldst först) och de fästa. Markerar chatten som läst. */
export async function getChannelView(db: DbClient, viewer: ChatViewer, channelId: string, now = new Date(), limit = 100) {
  const c = await loadChannel(db, viewer, channelId);
  const rows = await db.chatMessage.findMany({
    where: { channelId },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true, authorId: true, body: true, createdAt: true, deletedAt: true, pinnedAt: true, author: { select: userSelect } },
  });
  const pinnedRows = await db.chatMessage.findMany({
    where: { channelId, pinnedAt: { not: null }, deletedAt: null },
    orderBy: { pinnedAt: "desc" },
    take: 5,
    select: { id: true, authorId: true, body: true, createdAt: true, deletedAt: true, pinnedAt: true, author: { select: userSelect } },
  });
  const toRow = (m: (typeof rows)[number]): ChatMessageRow => ({
    id: m.id,
    authorId: m.authorId,
    authorName: nameOf(m.author),
    authorAvatarUrl: avatarUrl(m.author),
    body: m.deletedAt ? "" : m.body,
    createdAt: m.createdAt,
    deleted: Boolean(m.deletedAt),
    pinned: Boolean(m.pinnedAt),
    mine: m.authorId === viewer.userId,
    canDelete: !m.deletedAt && canDeleteMessage(viewer, m.authorId),
  });
  // Markera som läst bara när något nytt har kommit sedan förra gången (sidan hämtas om regelbundet och ska då inte skriva).
  const readState = await db.chatReadState.findUnique({ where: { channelId_userId: { channelId, userId: viewer.userId } }, select: { lastReadAt: true } });
  const newest = rows[0]?.createdAt;
  if (!readState || (newest && readState.lastReadAt < newest)) {
    await db.chatReadState.upsert({ where: { channelId_userId: { channelId, userId: viewer.userId } }, create: { channelId, userId: viewer.userId, lastReadAt: now }, update: { lastReadAt: now } });
  }
  let title = c.name ?? "";
  if (c.kind === "DIRECT") {
    const otherId = c.userAId === viewer.userId ? c.userBId! : c.userAId!;
    const other = await db.user.findUniqueOrThrow({ where: { id: otherId }, select: userSelect });
    title = nameOf(other);
  }
  return { id: c.id, kind: c.kind, title, audience: c.audience, messages: rows.reverse().map(toRow), pinned: pinnedRows.map(toRow), canPin: canPin(viewer) };
}

/** Vem en notis till en användare ska länka till (Admin eller rätt personalpanel). */
async function chatLinkFor(db: DbClient, userId: string, channelId: string): Promise<string> {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true, employees: { where: { status: "ACTIVE" }, select: { category: true } } } });
  const categories: WorkCategory[] = [...new Set<WorkCategory>(u.employees.map((e: { category: WorkCategory }) => e.category))];
  return `${chatPathFor({ isAdmin: u.role === "ADMIN", categories })}?k=${encodeURIComponent(channelId)}`;
}

export async function sendMessage(db: PrismaClient, viewer: ChatViewer, channelId: string, raw: string, now = new Date()): Promise<string> {
  const body = normalizeMessage(raw);
  if (!body) throw new ValidationError(raw.trim() ? "Meddelandet är för långt (högst 2000 tecken)." : "Skriv ett meddelande.");
  const c = await loadChannel(db, viewer, channelId);
  // Skydd mot spam och fastnade knappar: högst 20 meddelanden per minut och person.
  const lastMinute = await db.chatMessage.count({ where: { authorId: viewer.userId, createdAt: { gt: new Date(now.getTime() - 60_000), lte: now } } });
  if (lastMinute >= CHAT_RATE_PER_MINUTE) throw new ValidationError("Du skickar för många meddelanden. Vänta en minut.");
  return db.$transaction(async (tx) => {
    const m = await tx.chatMessage.create({ data: { channelId, authorId: viewer.userId, body, createdAt: now }, select: { id: true } });
    await tx.chatChannel.update({ where: { id: channelId }, data: { lastMessageAt: now } });
    await tx.chatReadState.upsert({ where: { channelId_userId: { channelId, userId: viewer.userId } }, create: { channelId, userId: viewer.userId, lastReadAt: now }, update: { lastReadAt: now } });
    if (c.kind === "DIRECT") {
      const to = c.userAId === viewer.userId ? c.userBId! : c.userAId!;
      const from = await tx.user.findUniqueOrThrow({ where: { id: viewer.userId }, select: userSelect });
      await notify(tx, { userIds: [to], type: "CHAT_DIRECT_MESSAGE", title: `Meddelande från ${nameOf(from)}`, body: preview(body, 140), linkPath: await chatLinkFor(tx, to, channelId), entityType: "ChatChannel", entityId: channelId, at: now });
    }
    return m.id;
  });
}

async function loadMessage(db: DbClient, viewer: ChatViewer, messageId: string) {
  const m = await db.chatMessage.findUnique({ where: { id: messageId }, select: { id: true, channelId: true, authorId: true, body: true, deletedAt: true, pinnedAt: true } });
  if (!m) throw new NotFoundError("Meddelandet finns inte.");
  const c = await loadChannel(db, viewer, m.channelId);
  return { m, c };
}

/** Tar bort ett meddelande (eget, eller vilket som helst för Admin). Texten töms; att Admin tog bort någon annans loggas. */
export async function deleteMessage(db: PrismaClient, viewer: ChatViewer, messageId: string, now = new Date()): Promise<void> {
  const { m } = await loadMessage(db, viewer, messageId);
  if (m.deletedAt) return;
  if (!canDeleteMessage(viewer, m.authorId)) throw new ForbiddenError("Du kan bara ta bort dina egna meddelanden.");
  await db.$transaction(async (tx) => {
    await tx.chatMessage.update({ where: { id: m.id }, data: { body: "", deletedAt: now, pinnedAt: null, pinnedById: null } });
    if (m.authorId !== viewer.userId) await writeAudit(tx, { actorId: viewer.userId, action: "CHAT_MESSAGE_REMOVED", entityType: "ChatMessage", entityId: m.id, metadata: { channelId: m.channelId } });
  });
}

/** Fäster eller lossar ett meddelande (bara Admin). Att fästa skickar en notis till alla som ser chatten. */
export async function setPinned(db: PrismaClient, viewer: ChatViewer, messageId: string, pinned: boolean, now = new Date()): Promise<void> {
  if (!canPin(viewer)) throw new ForbiddenError("Bara Admin kan fästa meddelanden.");
  const { m, c } = await loadMessage(db, viewer, messageId);
  if (m.deletedAt) throw new ValidationError("Meddelandet är borttaget.");
  if (Boolean(m.pinnedAt) === pinned) return;
  await db.$transaction(async (tx) => {
    await tx.chatMessage.update({ where: { id: m.id }, data: pinned ? { pinnedAt: now, pinnedById: viewer.userId } : { pinnedAt: null, pinnedById: null } });
    await writeAudit(tx, { actorId: viewer.userId, action: pinned ? "CHAT_MESSAGE_PINNED" : "CHAT_MESSAGE_UNPINNED", entityType: "ChatMessage", entityId: m.id, metadata: { channelId: m.channelId } });
    if (!pinned) return;
    const recipients = c.kind === "DIRECT" ? [c.userAId!, c.userBId!] : await audienceUserIds(tx, c.audience!);
    const others = recipients.filter((id) => id !== viewer.userId);
    for (const id of others) {
      await notify(tx, { userIds: [id], type: "CHAT_PINNED", title: c.kind === "GROUP" ? `Viktigt i ${c.name}` : "Viktigt meddelande", body: preview(m.body, 140), linkPath: await chatLinkFor(tx, id, c.id), entityType: "ChatChannel", entityId: c.id, at: now });
    }
  });
}

/** Alla aktiva användare som ser en gruppchatt. */
async function audienceUserIds(db: DbClient, audience: ChatAudience): Promise<string[]> {
  const admins = (await db.user.findMany({ where: { role: "ADMIN", isActive: true }, select: { id: true } })).map((u) => u.id);
  if (audience === "ADMINS") return admins;
  const employees = await db.employee.findMany({
    where: { status: "ACTIVE", userId: { not: null }, user: { isActive: true }, ...(audience === "ALL" ? {} : { category: audience }) },
    select: { userId: true },
  });
  return [...new Set([...admins, ...employees.map((e) => e.userId!)])];
}

export type DirectTarget = { userId: string; name: string; isAdmin: boolean };

/** Vem den inloggade kan starta en direktchatt med. */
export async function listDirectTargets(db: DbClient, viewer: ChatViewer): Promise<DirectTarget[]> {
  const users = await db.user.findMany({
    where: { isActive: true, id: { not: viewer.userId }, ...(viewer.isAdmin ? { OR: [{ role: "ADMIN" }, { employees: { some: { status: "ACTIVE" } } }] } : { role: "ADMIN" }) },
    select: { ...userSelect, role: true },
  });
  return users.map((u) => ({ userId: u.id, name: nameOf(u), isAdmin: u.role === "ADMIN" })).sort((a, b) => a.name.localeCompare(b.name, "sv"));
}

/** Öppnar (eller skapar) direktchatten med en person. */
export async function openDirect(db: PrismaClient, viewer: ChatViewer, otherUserId: string): Promise<string> {
  const other = await db.user.findUnique({ where: { id: otherUserId }, select: { id: true, role: true, isActive: true } });
  if (!other || !other.isActive || !canStartDirect(viewer, { userId: other.id, isAdmin: other.role === "ADMIN" })) throw new ForbiddenError("Du kan inte starta en chatt med den personen.");
  const pair = directPair(viewer.userId, other.id);
  const c = await db.chatChannel.upsert({ where: { userAId_userBId: pair }, create: { kind: "DIRECT", ...pair }, update: {}, select: { id: true } });
  return c.id;
}
