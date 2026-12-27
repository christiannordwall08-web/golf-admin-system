"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { kronorToOre } from "@/domain/money";
import { requirePermission } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError, UnauthenticatedError } from "@/server/errors";
import { addOperatingCost, saveSeason, voidOperatingCost } from "@/server/services/statistics";

export type StatsFormState = { ok?: boolean; message?: string; error?: string; nonce?: string };

const costSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, "Välj en månad."),
  category: z.enum(["GOLFSHOP", "BOLLPLOCKARE"], { error: "Välj golfshopen eller rangen." }),
  kind: z.enum(["PURCHASES", "OTHER"], { error: "Välj typ av kostnad." }),
  amount: z.string().min(1, "Ange beloppet i kronor.").max(40),
  note: z.string().max(200, "Anteckningen får vara högst 200 tecken.").default(""),
});

const str = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");

export async function addCostAction(_prev: StatsFormState, formData: FormData): Promise<StatsFormState> {
  try {
    const session = await requirePermission("statistics:manage");
    const parsed = costSchema.safeParse({ month: str(formData, "month"), category: str(formData, "category"), kind: str(formData, "kind"), amount: str(formData, "amount"), note: str(formData, "note") });
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Kontrollera uppgifterna." };
    let amountOre: number;
    try {
      amountOre = kronorToOre(parsed.data.amount.replace(/\s*kr$/i, ""));
    } catch {
      return { error: "Beloppet ska vara i kronor, t.ex. 12 345,50." };
    }
    await addOperatingCost(getDb(), { id: session.user.id, role: session.user.actingRole }, { month: parsed.data.month, category: parsed.data.category, kind: parsed.data.kind, amountOre, note: parsed.data.note });
    revalidatePath("/admin/statistik");
    return { ok: true, message: "Kostnaden är registrerad.", nonce: crypto.randomUUID() };
  } catch (e) {
    if (e instanceof UnauthenticatedError) redirect("/login");
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

export async function voidCostAction(formData: FormData): Promise<void> {
  const session = await requirePermission("statistics:manage");
  const id = z.string().min(1).max(60).safeParse(formData.get("id"));
  if (!id.success) return;
  try {
    await voidOperatingCost(getDb(), { id: session.user.id, role: session.user.actingRole }, id.data);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
  }
  revalidatePath("/admin/statistik");
}

const seasonSchema = z.object({ sm: z.coerce.number().int(), sd: z.coerce.number().int(), em: z.coerce.number().int(), ed: z.coerce.number().int() });

export async function saveSeasonAction(_prev: StatsFormState, formData: FormData): Promise<StatsFormState> {
  try {
    const session = await requirePermission("statistics:manage");
    const p = seasonSchema.safeParse({ sm: str(formData, "sm"), sd: str(formData, "sd"), em: str(formData, "em"), ed: str(formData, "ed") });
    if (!p.success) return { error: "Kontrollera säsongens datum." };
    await saveSeason(getDb(), { id: session.user.id, role: session.user.actingRole }, { startMonth: p.data.sm, startDay: p.data.sd, endMonth: p.data.em, endDay: p.data.ed });
    revalidatePath("/admin/statistik");
    return { ok: true, message: "Säsongen är sparad.", nonce: crypto.randomUUID() };
  } catch (e) {
    if (e instanceof UnauthenticatedError) redirect("/login");
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}
