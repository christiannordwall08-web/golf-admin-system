"use server";

import { revalidatePath } from "next/cache";
import type { WorkCategory } from "@/domain/roles";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { saveMyAvailability } from "@/server/services/availability";

export type AvailabilityState = { ok?: string; error?: string };

const list = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string).split(",").map((s) => s.trim()).filter(Boolean).slice(0, 62) : []);

/** Personen sparar sina önskemål för en månad. Tjänsten kontrollerar att hen har en anställning i gruppen och att månaden inte är slut. */
export async function saveAvailabilityAction(_prev: AvailabilityState, formData: FormData): Promise<AvailabilityState> {
  const s = await requirePermission("availability:submit");
  const category: WorkCategory = formData.get("category") === "BOLLPLOCKARE" ? "BOLLPLOCKARE" : "GOLFSHOP";
  const wantedRaw = String(formData.get("wantedShifts") ?? "").trim();
  try {
    await saveMyAvailability(getDb(), toActor(s), {
      category,
      year: Number(formData.get("year")),
      month: Number(formData.get("month")),
      cannot: list(formData, "cannot"),
      prefer: list(formData, "prefer"),
      wantedShifts: wantedRaw === "" ? null : Number(wantedRaw),
      note: String(formData.get("note") ?? "").slice(0, 400),
    });
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
  for (const p of ["/golfshop/ledighet", "/bollplockare/ledighet", "/admin/schema"]) revalidatePath(p);
  return { ok: "Sparat. Admin ser dina önskemål när schemat görs." };
}
