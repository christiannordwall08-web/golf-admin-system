"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { WorkCategory } from "@/domain/roles";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError, UnauthenticatedError } from "@/server/errors";
import { copyShifts } from "@/server/services/schedule-copy";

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
    return {
      ok: `${r.created} pass kopierades${r.skipped.length ? `, ${r.skipped.length} hoppades över.` : "."}${r.employeesNotified > 0 ? ` ${r.employeesNotified} ${r.employeesNotified === 1 ? "person" : "personer"} fick en notis.` : ""}`,
      skipped: r.skipped.slice(0, 30),
    };
  } catch (e) {
    if (e instanceof UnauthenticatedError) redirect("/login");
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}
