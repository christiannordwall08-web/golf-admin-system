"use server";

import { revalidatePath } from "next/cache";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { reportSickForDay } from "@/server/services/time-off";

export type SickState = { done?: boolean; message?: string; error?: string };

/** "Jag är sjuk idag/imorgon" (anställd). Inga hälsouppgifter tas emot eller sparas: bara dag och grupp. */
export async function reportSickAction(_prev: SickState, formData: FormData): Promise<SickState> {
  const s = await requirePermission("timeoff:request");
  const category = formData.get("category") === "BOLLPLOCKARE" ? "BOLLPLOCKARE" : "GOLFSHOP";
  const day = formData.get("day") === "tomorrow" ? "tomorrow" : "today";
  try {
    const r = await reportSickForDay(getDb(), toActor(s), { category, day });
    for (const path of ["/golfshop", "/golfshop/schema", "/golfshop/lediga-pass", "/bollplockare", "/bollplockare/schema", "/bollplockare/lediga-pass", "/anstalld", "/admin"]) revalidatePath(path);
    const started = r.startedShifts > 0 ? ` ${r.startedShifts === 1 ? "Ett pass har" : `${r.startedShifts} pass har`} redan börjat och ligger kvar. Prata med Admin om det.` : "";
    return { done: true, message: `Klart. Admin och dina kollegor har fått veta.${started}` };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}
