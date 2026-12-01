"use server";

import { revalidatePath } from "next/cache";
import type { WorkCategory } from "@/domain/roles";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { cancelOvertimeRequest, createOvertimeRequest } from "@/server/services/overtime";

export type OvertimeState = { ok?: string; error?: string };

const text = (f: FormData, k: string, max = 400) => (typeof f.get(k) === "string" ? (f.get(k) as string).slice(0, max) : "");
const paths = ["/golfshop/timmar", "/bollplockare/timmar", "/admin/rapporter", "/admin"];

/** Personen rapporterar att hen jobbat längre än passet. Tjänsten kontrollerar att passet är personens eget och avslutat. */
export async function createOvertimeAction(_prev: OvertimeState, formData: FormData): Promise<OvertimeState> {
  const s = await requirePermission("overtime:request");
  const category: WorkCategory = formData.get("category") === "BOLLPLOCKARE" ? "BOLLPLOCKARE" : "GOLFSHOP";
  try {
    await createOvertimeRequest(getDb(), toActor(s), { category, shiftId: text(formData, "shiftId", 60), minutes: Number(text(formData, "minutes", 6)), note: text(formData, "note", 300) });
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
  for (const p of paths) revalidatePath(p);
  return { ok: "Skickat. Admin svarar här, och du får en notis." };
}

export async function cancelOvertimeAction(formData: FormData): Promise<void> {
  const s = await requirePermission("overtime:request");
  const id = text(formData, "id", 60);
  if (id) await cancelOvertimeRequest(getDb(), toActor(s), id);
  for (const p of paths) revalidatePath(p);
}
