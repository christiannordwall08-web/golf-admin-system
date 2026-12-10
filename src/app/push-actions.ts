"use server";

import { headers } from "next/headers";
import { mustSetUpTwoFactor, requireUser } from "@/server/auth/current-user";
import { TWO_FACTOR_REQUIRED_MESSAGE } from "@/server/auth/two-factor-policy";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { removePushSubscription, savePushSubscription } from "@/server/services/push";

export type PushActionResult = { ok: boolean; error?: string };

/**
 * Den inloggade slår på push på den här enheten. Prenumerationen kopplas alltid till sessionens användare OCH session,
 * så att den försvinner när man loggar ut. En administratör som måste slå på tvåfaktor får inga notiser förrän det är gjort.
 */
export async function subscribePushAction(subscription: unknown): Promise<PushActionResult> {
  const session = await requireUser();
  if (mustSetUpTwoFactor(session)) return { ok: false, error: TWO_FACTOR_REQUIRED_MESSAGE };
  try {
    await savePushSubscription(getDb(), { userId: session.user.id, sessionId: session.sessionId }, subscription, (await headers()).get("user-agent"));
    return { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function unsubscribePushAction(endpoint: unknown): Promise<PushActionResult> {
  const session = await requireUser();
  if (typeof endpoint !== "string" || endpoint.length > 1000) return { ok: false, error: "Ogiltig enhet." };
  await removePushSubscription(getDb(), session.user.id, endpoint);
  return { ok: true };
}
