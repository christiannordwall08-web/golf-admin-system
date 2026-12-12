"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { type SuggestParams, applyScheduleSuggestion } from "@/server/services/schedule-suggest";

const schema = z.object({
  kat: z.enum(["golfshop", "bollplockare"]).default("golfshop"),
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  weekdays: z.string().regex(/^[1-7](,[1-7])*$/, "Välj minst en veckodag."),
  perDay: z.coerce.number().int().min(1).max(6),
  from: z.string().regex(/^\d{2}:\d{2}$/),
  to: z.string().regex(/^\d{2}:\d{2}$/),
  holidays: z.enum(["1", "0"]),
});

/** Lägger in det Admin sett som förslag, som UTKAST. Räknar om förslaget med samma värden och publicerar aldrig något. */
export async function applySuggestionAction(formData: FormData): Promise<void> {
  const session = await requirePermission("schedule:write");
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/admin/schema/forslag");
  const v = parsed.data;
  // De som Admin kryssat i för det här förslaget. Skickas ingen lista med används de som är markerade under Personal.
  const personIds = formData.get("perssatt") === "1" ? formData.getAll("pers").filter((x): x is string => typeof x === "string" && /^[a-z0-9]{10,40}$/i.test(x)) : undefined;
  const params: SuggestParams = { category: v.kat === "bollplockare" ? "BOLLPLOCKARE" : "GOLFSHOP", year: v.year, month: v.month, weekdays: v.weekdays.split(",").map(Number), perDay: v.perDay, from: v.from, to: v.to, includeHolidays: v.holidays === "1", personIds };
  const m = `${v.year}-${String(v.month).padStart(2, "0")}`;
  try {
    const r = await applyScheduleSuggestion(getDb(), { id: session.user.id, role: "ADMIN" }, params);
    const qs = new URLSearchParams({ kat: v.kat, m, forslag: `${r.created}`, hoppade: `${r.skipped.length}` });
    redirect(`/admin/schema?${qs.toString()}`);
  } catch (e) {
    if (e instanceof AppError) redirect(`/admin/schema/forslag?${new URLSearchParams({ kat: v.kat, m, fel: e.message }).toString()}`);
    throw e;
  }
}
