"use server";

import { requireUser } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { changeOwnPassword } from "@/server/services/own-account";

export type ChangePasswordState = { ok?: string; error?: string };

/** Den inloggade byter sitt eget lösenord. Fungerar i alla paneler (Admin, Golfshop, Bollplockare). */
export async function changePasswordAction(_prev: ChangePasswordState, formData: FormData): Promise<ChangePasswordState> {
  const session = await requireUser();
  const get = (k: string) => (typeof formData.get(k) === "string" ? (formData.get(k) as string) : "");
  try {
    await changeOwnPassword(getDb(), { userId: session.user.id, sessionId: session.sessionId }, { current: get("current"), next: get("next"), confirm: get("confirm") });
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
  return { ok: "Lösenordet är bytt. Dina andra inloggningar (andra enheter) har avslutats." };
}
