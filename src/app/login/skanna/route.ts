import { type NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME } from "@/server/auth/constants";
import { homeOf } from "@/server/auth/current-user";
import { expiredSessionCookie } from "@/server/auth/session-cookie";
import { revokeSession, validateSession } from "@/server/auth/session-store";
import { getDb } from "@/server/db";
import { decideScanEntry, scanLoginUrl } from "./scan-entry";

export const dynamic = "force-dynamic";

/**
 * Hit skickar proxyn den som öppnar skyltens QR-kod. Utloggningen görs här på servern (inte i proxyn): sessionen återkallas i
 * databasen och kakan tas bort med samma attribut som när den sattes (`Secure` i drift, krävs för `__Host-`-kakan).
 */
export async function GET(request: NextRequest) {
  const db = getDb();
  const now = new Date();
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = token ? await validateSession(db, token, now) : null;
  const created = session
    ? await db.session.findUnique({ where: { id: session.sessionId }, select: { createdAt: true } })
    : null;
  const decision = decideScanEntry(
    request.nextUrl.searchParams.get("next"),
    session && created ? { context: session.context, createdAt: created.createdAt } : null,
    now,
  );
  const to = (path: string) => NextResponse.redirect(new URL(path, request.url), 303);

  switch (decision.kind) {
    case "INVALID":
      return to("/login");
    case "ADMIN":
      return to(homeOf(session!));
    case "PASS":
      return to(decision.to);
    case "LOGIN": {
      const response = to(scanLoginUrl(decision.next));
      if (token) {
        // Även en ogiltig eller utgången kaka tas bort, så att inloggningssidan inte ser en gammal session.
        await revokeSession(db, token);
        response.cookies.set(expiredSessionCookie());
      }
      return response;
    }
  }
}
