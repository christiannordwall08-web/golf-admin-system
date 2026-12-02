import type { WorkCategory } from "./roles";

/**
 * Chattens regler, utan databas. Gruppchattar syns för en målgrupp. Direktchattar är mellan två personer där minst
 * en är administratör (personal skriver inte privat med varandra i appen). Bara Admin fäster meddelanden.
 * "Admin" betyder här att sessionen är en adminsession (CLAUDE.md regel 10), inte kontots åtkomstnivå.
 */
export type ChatAudience = "ALL" | "GOLFSHOP" | "BOLLPLOCKARE" | "ADMINS";
export type ChatViewer = { userId: string; isAdmin: boolean; categories: readonly WorkCategory[] };
export type ChannelAccess = { kind: "GROUP"; audience: ChatAudience } | { kind: "DIRECT"; userAId: string; userBId: string };

export const CHAT_MAX_LENGTH = 2000;

export function canSeeGroup(viewer: ChatViewer, audience: ChatAudience): boolean {
  if (viewer.isAdmin) return true;
  if (audience === "ALL") return viewer.categories.length > 0;
  if (audience === "ADMINS") return false;
  return viewer.categories.includes(audience);
}

export function canSeeChannel(viewer: ChatViewer, ch: ChannelAccess): boolean {
  return ch.kind === "GROUP" ? canSeeGroup(viewer, ch.audience) : ch.userAId === viewer.userId || ch.userBId === viewer.userId;
}

/** Får starta en direktchatt med någon: Admin med vem som helst, personal bara med en administratör. Aldrig med sig själv. */
export function canStartDirect(viewer: ChatViewer, other: { userId: string; isAdmin: boolean }): boolean {
  return other.userId !== viewer.userId && (viewer.isAdmin || other.isAdmin);
}

/** En direktchatt per par: deltagarna i fast ordning. */
export function directPair(a: string, b: string): { userAId: string; userBId: string } {
  return a < b ? { userAId: a, userBId: b } : { userAId: b, userBId: a };
}

export function canDeleteMessage(viewer: ChatViewer, authorId: string): boolean {
  return viewer.isAdmin || viewer.userId === authorId;
}

export function canPin(viewer: ChatViewer): boolean {
  return viewer.isAdmin;
}

/** Städar texten: tar bort kontrolltecken, högst två tomma rader i rad, trimmar. Null om inget återstår eller texten är för lång. */
export function normalizeMessage(raw: string): string | null {
  const s = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/g, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!s || s.length > CHAT_MAX_LENGTH) return null;
  return s;
}

/** Kort förhandsvisning för listan och notiser. */
export function preview(body: string, max = 80): string {
  const one = body.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** Var chatten ligger för en person (för notislänkar): Admin, en av personalpanelerna eller den samlade vyn. */
export function chatPathFor(target: { isAdmin: boolean; categories: readonly WorkCategory[] }): string {
  if (target.isAdmin) return "/admin/chatt";
  if (target.categories.length > 1) return "/anstalld/chatt";
  return target.categories[0] === "BOLLPLOCKARE" ? "/bollplockare/chatt" : "/golfshop/chatt";
}

export const CHAT_BASE_PATHS = ["/admin/chatt", "/golfshop/chatt", "/bollplockare/chatt", "/anstalld/chatt"] as const;
export type ChatBasePath = (typeof CHAT_BASE_PATHS)[number];
export function isChatBasePath(p: unknown): p is ChatBasePath {
  return typeof p === "string" && (CHAT_BASE_PATHS as readonly string[]).includes(p);
}
