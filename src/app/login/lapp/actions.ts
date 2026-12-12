"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { homeFor, primaryCategory } from "@/domain/roles";
import { clientIpFromHeaders } from "@/server/auth/client-ip";
import { limiterKey, loginLimiter } from "@/server/auth/rate-limit";
import { readSessionToken, setSessionCookie } from "@/server/auth/session-cookie";
import { createSession, revokeSession } from "@/server/auth/session-store";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { redeemLoginSlip } from "@/server/services/login-slips";

/** Personen trycker "Logga in" på sin lapp. Lappen används upp och mobilen blir inloggad som personen. */
export async function redeemLoginSlipAction(formData: FormData): Promise<void> {
  const token = typeof formData.get("token") === "string" ? (formData.get("token") as string).slice(0, 64) : "";
  const db = getDb();
  const h = await headers();
  const ip = clientIpFromHeaders(h);
  const key = limiterKey(ip);
  if (key && loginLimiter.isBlocked(key, Date.now())) redirect(`/login/lapp/${encodeURIComponent(token)}`);

  let landing: string;
  try {
    const who = await redeemLoginSlip(db, token, { ipAddress: ip });
    // Bara en inloggning i taget i den här webbläsaren.
    await revokeSession(db, await readSessionToken());
    const { token: sessionToken, expiresAt } = await createSession(db, who.userId, "EMPLOYEE", { ipAddress: ip, userAgent: h.get("user-agent") });
    await setSessionCookie(sessionToken, expiresAt);
    if (key) loginLimiter.reset(key);
    landing = homeFor("EMPLOYEE", primaryCategory(who.role, who.categories), who.categories);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    if (key) loginLimiter.recordFailure(key, Date.now());
    redirect(`/login/lapp/${encodeURIComponent(token)}`); // sidan visar då att lappen inte fungerar
  }
  redirect(landing);
}
