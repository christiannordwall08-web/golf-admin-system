"use server";

import { revalidatePath } from "next/cache";
import type { WorkCategory } from "@/domain/roles";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { dateStringToDbDate, dbDateToString, formatDateLong, localToInstant } from "@/domain/time";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { cancelTimeOffRequest, createTimeOffRequest, decideTimeOffRequest } from "@/server/services/time-off";

export type TimeOffState = { ok?: string; error?: string; conflicts?: string[]; swapHref?: string; values?: { kind?: string; startDate?: string; endDate?: string; note?: string } };

const text = (f: FormData, k: string, max = 400) => (typeof f.get(k) === "string" ? (f.get(k) as string).slice(0, max) : "");
const categoryOf = (f: FormData): WorkCategory => (f.get("category") === "BOLLPLOCKARE" ? "BOLLPLOCKARE" : "GOLFSHOP");
const paths = ["/golfshop/ledighet", "/bollplockare/ledighet", "/admin/ledighet", "/admin"];

/** Personalen ansöker om ledighet. Fälten behålls om något är fel. */
export async function createTimeOffAction(_prev: TimeOffState, formData: FormData): Promise<TimeOffState> {
  const s = await requirePermission("timeoff:request");
  const values = { kind: text(formData, "kind"), startDate: text(formData, "startDate"), endDate: text(formData, "endDate"), note: text(formData, "note", 300) };
  const category = categoryOf(formData);
  try {
    await createTimeOffRequest(getDb(), toActor(s), { category, ...values });
  } catch (e) {
    if (e instanceof AppError) return { error: e.message, values };
    throw e;
  }
  for (const p of paths) revalidatePath(p);
  // Har personen pass de dagarna? Då säger vi det med en gång, så att hen vet att passen måste bytas bort.
  const mine = await getDb().shift.findMany({
    where: { assignedEmployee: { userId: s.user.id, category }, workStatus: { not: "CANCELLED" }, publicationStatus: "PUBLISHED", localDate: { gte: dateStringToDbDate(values.startDate), lte: dateStringToDbDate(values.endDate) } },
    select: { localDate: true },
    orderBy: { localDate: "asc" },
  });
  const conflicts = mine.map((x) => formatDateLong(localToInstant(dbDateToString(x.localDate), "12:00")));
  return {
    ok: "Ansökan är skickad. Admin svarar här och du får en notis.",
    conflicts,
    swapHref: `/${category === "BOLLPLOCKARE" ? "bollplockare" : "golfshop"}/byten/ny`,
  };
}

export async function cancelTimeOffAction(formData: FormData): Promise<void> {
  const s = await requirePermission("timeoff:request");
  const id = text(formData, "id", 60);
  if (id) await cancelTimeOffRequest(getDb(), toActor(s), id);
  for (const p of paths) revalidatePath(p);
}

export type DecideState = { ok?: string; error?: string };

/** Admin godkänner eller nekar. */
export async function decideTimeOffAction(_prev: DecideState, formData: FormData): Promise<DecideState> {
  const s = await requirePermission("timeoff:decide");
  try {
    await decideTimeOffRequest(getDb(), toActor(s), text(formData, "id", 60), { approve: formData.get("decision") === "approve", comment: text(formData, "comment", 300) });
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
  for (const p of paths) revalidatePath(p);
  return { ok: formData.get("decision") === "approve" ? "Godkänd." : "Nekad." };
}
