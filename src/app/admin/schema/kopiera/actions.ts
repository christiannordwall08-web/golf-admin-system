"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { WorkCategory } from "@/domain/roles";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError, UnauthenticatedError } from "@/server/errors";
import { copyShifts, weekAlignedOffset } from "@/server/services/schedule-copy";

export type CopyState = { error?: string; ok?: string; skipped?: { who: string; date: string; reason: string }[] };

/** Kopierar pass från ett datumintervall till ett annat (utkast, eller publicerade om Admin väljer det). */
export async function copyShiftsAction(_prev: CopyState, formData: FormData): Promise<CopyState> {
  const get = (k: string) => (typeof formData.get(k) === "string" ? (formData.get(k) as string) : "");
  try {
    const s = await requirePermission("schedule:write");
    if (s.context !== "ADMIN") throw new UnauthenticatedError();
    const r = await copyShifts(getDb(), toActor(s), {
      category: get("category") as WorkCategory,
      from: get("from"),
      to: get("to"),
      targetStart: get("targetStart"),
      publish: formData.get("publish") === "on",
    });
    revalidatePath("/admin/schema");
    const moved = weekAlignedOffset(get("from"), get("to"), get("targetStart"));
    const asked = Math.round((Date.parse(get("targetStart")) - Date.parse(get("from"))) / 86_400_000);
    return {
      ok: `${r.created} pass kopierades${r.skipped.length ? `, ${r.skipped.length} hoppades över` : ""}. Passen flyttades ${moved / 7} ${Math.abs(moved / 7) === 1 ? "vecka" : "veckor"}${moved > 0 ? " framåt" : " bakåt"}, så varje pass behåller sin veckodag${asked !== moved ? ` (du valde ett startdatum på en annan veckodag)` : ""}.`,
      skipped: r.skipped.slice(0, 30),
    };
  } catch (e) {
    if (e instanceof UnauthenticatedError) redirect("/login");
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}
