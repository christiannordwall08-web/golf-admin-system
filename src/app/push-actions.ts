"use server";

import { headers } from "next/headers";
import { requireUser } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { removePushSubscription, savePushSubscription } from "@/server/services/push";

export type PushActionResult = { ok: boolean; error?: string };

/** Den inloggade slår på push på den här enheten. Prenumerationen kopplas alltid till sessionens användare. */
export async function subscribePushAction(subscription: unknown): Promise<PushActionResult> {
  const session = await requireUser();
  try {
    await savePushSubscription(getDb(), session.user.id, subscription, (await headers()).get("user-agent"));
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
