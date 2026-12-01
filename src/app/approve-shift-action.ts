"use server";

import { revalidatePath } from "next/cache";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import type { WorkCategory } from "@/domain/roles";
import { approveAllMyShifts, approveMyShift } from "@/server/services/shift-response";

/** Den anställde godkänner ett publicerat pass hen är ansvarig för. Tjänsten kontrollerar att passet är personens eget. */
export async function approveShiftAction(formData: FormData): Promise<void> {
  const s = await requirePermission("shift:respond:own");
  const id = formData.get("shiftId");
  if (typeof id === "string" && id) await approveMyShift(getDb(), toActor(s), id);
  for (const path of ["/golfshop", "/golfshop/schema", "/bollplockare", "/bollplockare/schema", "/anstalld"]) revalidatePath(path);
}

/** Bekräftar alla mina väntande pass i en arbetsgrupp. */
export async function approveAllShiftsAction(formData: FormData): Promise<void> {
  const s = await requirePermission("shift:respond:own");
  const category = formData.get("category") === "BOLLPLOCKARE" ? ("BOLLPLOCKARE" as WorkCategory) : ("GOLFSHOP" as WorkCategory);
  await approveAllMyShifts(getDb(), toActor(s), category);
  for (const path of ["/golfshop", "/golfshop/schema", "/bollplockare", "/bollplockare/schema", "/anstalld"]) revalidatePath(path);
}
