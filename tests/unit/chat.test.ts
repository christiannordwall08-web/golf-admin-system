import { describe, expect, it } from "vitest";
import { canDeleteMessage, canPin, canSeeChannel, canSeeGroup, canStartDirect, chatPathFor, directPair, directWriteBlock, isChatBasePath, isReachable, normalizeMessage, preview } from "@/domain/chat";

const admin = { userId: "a", isAdmin: true, categories: [] };
const shop = { userId: "s", isAdmin: false, categories: ["GOLFSHOP" as const] };
const ball = { userId: "b", isAdmin: false, categories: ["BOLLPLOCKARE" as const] };

describe("chattens regler", () => {
  it("vem som ser vilken grupp", () => {
    expect(canSeeGroup(admin, "ADMINS")).toBe(true);
    expect(canSeeGroup(shop, "ALL")).toBe(true);
    expect(canSeeGroup(shop, "BOLLPLOCKARE")).toBe(false);
    expect(canSeeGroup(ball, "BOLLPLOCKARE")).toBe(true);
    expect(canSeeGroup(ball, "ADMINS")).toBe(false);
    expect(canSeeGroup({ userId: "x", isAdmin: false, categories: [] }, "ALL")).toBe(false);
  });

  it("direktchattar: bara deltagarna, och minst en är admin", () => {
    const pair = directPair("s", "a");
    expect(pair).toEqual({ userAId: "a", userBId: "s" });
    expect(canSeeChannel(shop, { kind: "DIRECT", ...pair })).toBe(true);
    expect(canSeeChannel(ball, { kind: "DIRECT", ...pair })).toBe(false);
    expect(canSeeChannel(admin, { kind: "DIRECT", userAId: "b", userBId: "s" })).toBe(false); // inte ens Admin läser andras
    expect(canStartDirect(shop, { userId: "a", isAdmin: true })).toBe(true);
    expect(canStartDirect(shop, { userId: "b", isAdmin: false })).toBe(false);
    expect(canStartDirect(admin, { userId: "b", isAdmin: false })).toBe(true);
    expect(canStartDirect(admin, { userId: "a", isAdmin: true })).toBe(false);
  });

  it("ta bort och fästa", () => {
    expect(canDeleteMessage(shop, "s")).toBe(true);
    expect(canDeleteMessage(shop, "b")).toBe(false);
    expect(canDeleteMessage(admin, "b")).toBe(true);
    expect(canPin(admin)).toBe(true);
    expect(canPin(shop)).toBe(false);
  });

  it("städar text och ger korta förhandsvisningar", () => {
    expect(normalizeMessage("  Hej\r\n\r\n\r\n\r\nalla‮  ")).toBe("Hej\n\nalla");
    expect(normalizeMessage("   ")).toBeNull();
    expect(normalizeMessage("x".repeat(2001))).toBeNull();
    expect(preview("a  b\nc", 10)).toBe("a b c");
    expect(preview("x".repeat(100), 10)).toBe(`${"x".repeat(9)}…`);
  });

  it("länkar till rätt panel och godtar bara kända sidor", () => {
    expect(chatPathFor({ isAdmin: true, categories: ["GOLFSHOP"] })).toBe("/admin/chatt");
    expect(chatPathFor({ isAdmin: false, categories: ["BOLLPLOCKARE"] })).toBe("/bollplockare/chatt");
    expect(chatPathFor({ isAdmin: false, categories: ["GOLFSHOP", "BOLLPLOCKARE"] })).toBe("/anstalld/chatt");
    expect(isChatBasePath("/golfshop/chatt")).toBe(true);
    expect(isChatBasePath("https://evil.example")).toBe(false);
  });

  it("direktchatt: vid varje meddelande måste minst en vara admin och mottagaren gå att nå", () => {
    const activeAdmin = { isActive: true, isAdmin: true, hasActiveEmployment: false };
    const employee = { isActive: true, isAdmin: false, hasActiveEmployment: true };
    const formerAdmin = { isActive: true, isAdmin: false, hasActiveEmployment: true }; // borttagen som admin, kvar som anställd
    const inactive = { isActive: false, isAdmin: false, hasActiveEmployment: true };
    const quit = { isActive: true, isAdmin: false, hasActiveEmployment: false }; // anställningen avslutad, kontot kvar
    expect(directWriteBlock(activeAdmin, employee)).toBeNull();
    expect(directWriteBlock(employee, activeAdmin)).toBeNull();
    expect(directWriteBlock(formerAdmin, employee)).toBe("NO_ADMIN");
    expect(directWriteBlock(employee, formerAdmin)).toBe("NO_ADMIN");
    expect(directWriteBlock(activeAdmin, inactive)).toBe("RECIPIENT_INACTIVE");
    expect(directWriteBlock(activeAdmin, quit)).toBe("RECIPIENT_INACTIVE");
    expect(directWriteBlock(employee, { ...activeAdmin, isActive: false })).toBe("RECIPIENT_INACTIVE");
    expect(isReachable(activeAdmin)).toBe(true);
    expect(isReachable(quit)).toBe(false);
    expect(isReachable(inactive)).toBe(false);
  });
});
