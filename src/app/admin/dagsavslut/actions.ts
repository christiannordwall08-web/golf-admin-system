"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { redirect } from "next/navigation";
import { parseClosingSplit, parseDayTotal } from "@/domain/daily-closing";
import { AppError, ValidationError } from "@/server/errors";
import { correctDailyClosing, markClosingReviewed } from "@/server/services/daily-closing";
import { getStorage } from "@/server/storage/file-storage";

export async function markReviewedAction(formData: FormData): Promise<void> {
  const session = await requirePermission("dailyclosing:read:all");
  const id = z.string().min(1).max(60).safeParse(formData.get("id"));
  if (!id.success) return;
  await markClosingReviewed(getDb(), { id: session.user.id, role: session.user.actingRole }, id.data);
  revalidatePath("/admin/dagsavslut");
}

const correctSchema = z.object({
  id: z.string().min(1).max(60),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  total: z.string().max(40),
  shop: z.string().max(40).default(""),
  range: z.string().max(40).default(""),
  vat: z.string().max(40).default(""),
  reason: z.string().max(400),
});

/** Admin rättar ett dagsavslut: skapar en ny rad som ersätter det förra. Originalet och bilden finns kvar. */
export async function correctClosingAction(formData: FormData): Promise<void> {
  const session = await requirePermission("dailyclosing:read:all");
  const str = (k: string) => (typeof formData.get(k) === "string" ? (formData.get(k) as string) : "");
  const parsed = correctSchema.safeParse({ id: str("id"), date: str("date"), total: str("total"), shop: str("shop"), range: str("range"), vat: str("vat"), reason: str("reason") });
  if (!parsed.success) redirect("/admin/dagsavslut");
  const back = (qs: string) => redirect(`/admin/dagsavslut?datum=${parsed.data.date}&${qs}`);
  let error = "";
  try {
    const total = parseDayTotal(parsed.data.total);
    if (!total.ok) throw new ValidationError(total.message);
    const split = parseClosingSplit(total.ore, { shop: parsed.data.shop, range: parsed.data.range, vat: parsed.data.vat });
    if (!split.ok) throw new ValidationError(split.message);
    await correctDailyClosing(getDb(), getStorage(), { id: session.user.id, role: session.user.actingRole }, { closingId: parsed.data.id, dayTotalOre: total.ore, ...split.split, reason: parsed.data.reason });
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    error = e.message;
  }
  revalidatePath("/admin/dagsavslut");
  back(error ? `fel=${encodeURIComponent(error)}` : "rattat=1");
}
