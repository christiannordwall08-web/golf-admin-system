import type { ChatViewer } from "@/domain/chat";
import type { SessionUser } from "@/server/auth/session-store";

/** Chattens syn på den inloggade: adminsession eller personal med sina arbetskategorier (CLAUDE.md regel 10). */
export function chatViewer(session: SessionUser): ChatViewer {
  return {
    userId: session.user.id,
    isAdmin: session.context === "ADMIN",
    categories: session.context === "EMPLOYEE" ? session.user.employments.map((e) => e.category) : [],
  };
}
