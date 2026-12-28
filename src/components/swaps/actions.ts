"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { flashErrorCode } from "@/domain/flash";
import { type WorkCategory, safeInternalPath } from "@/domain/roles";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError, UnauthenticatedError } from "@/server/errors";
import { cancelSwapRequest, createSwapRequest, decideSwap, postSwapMessage, respondToSwap } from "@/server/services/swaps";
import { SWAP_DECISION_ERRORS } from "./errors";

/** Server Actions för passbyten. Behörighet och regler kontrolleras i tjänsten; här översätts bara fel till meddelanden. */
export type SwapFormState = { error?: string };

const area = (c: WorkCategory) => (c === "BOLLPLOCKARE" ? "bollplockare" : "golfshop");
const text = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");

function fail(e: unknown): SwapFormState {
  if (e instanceof UnauthenticatedError) redirect("/login");
  if (e instanceof AppError) return { error: e.message };
  throw e;
}

const createSchema = z.object({
  shiftId: z.string().min(1, "Välj ett pass."),
  kind: z.enum(["DIRECT", "OPEN", "EXCHANGE", "CHANGE"]),
  reason: z.string().trim().min(3, "Skriv ett kort meddelande (minst 3 tecken).").max(500),
  proposedEmployeeId: z.string().optional(),
  counterShiftId: z.string().optional(),
  category: z.enum(["GOLFSHOP", "BOLLPLOCKARE"]),
});

export async function createSwapAction(_prev: SwapFormState, formData: FormData): Promise<SwapFormState> {
  const parsed = createSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Ogiltiga uppgifter." };
  const d = parsed.data;
  let id: string;
  try {
    const s = await requirePermission("swap:request");
    ({ id } = await createSwapRequest(getDb(), toActor(s), {
      shiftId: d.shiftId,
      kind: d.kind,
      reason: d.reason,
      proposedEmployeeId: d.kind === "DIRECT" ? d.proposedEmployeeId || null : null,
      counterShiftId: d.kind === "EXCHANGE" ? d.counterShiftId || null : null,
    }));
  } catch (e) {
    return fail(e);
  }
  redirect(`/${area(d.category)}/byten/${id}`);
}

const idSchema = z.string().min(1).max(60);
const categorySchema = z.enum(["GOLFSHOP", "BOLLPLOCKARE"]);

/** Svar på en förfrågan (personalen). Fel visas i formuläret; lyckat svar laddar om förfrågan. */
export async function respondSwapAction(_prev: SwapFormState, formData: FormData): Promise<SwapFormState> {
  const id = idSchema.safeParse(text(formData, "id"));
  const category = categorySchema.safeParse(text(formData, "category"));
  if (!id.success || !category.success) return { error: "Ogiltig förfrågan. Ladda om sidan." };
  try {
    const s = await requirePermission("swap:request");
    await respondToSwap(getDb(), toActor(s), id.data, { accept: text(formData, "decision") === "accept", comment: text(formData, "comment").slice(0, 500) || null });
  } catch (e) {
    return fail(e);
  }
  revalidatePath(`/${area(category.data)}/byten`);
  redirect(`/${area(category.data)}/byten/${id.data}`);
}

export async function cancelSwapAction(_prev: SwapFormState, formData: FormData): Promise<SwapFormState> {
  const id = idSchema.safeParse(text(formData, "id"));
  const category = categorySchema.safeParse(text(formData, "category"));
  if (!id.success || !category.success) return { error: "Ogiltig förfrågan. Ladda om sidan." };
  try {
    const s = await requirePermission("swap:request");
    await cancelSwapRequest(getDb(), toActor(s), id.data);
  } catch (e) {
    return fail(e);
  }
  revalidatePath(`/${area(category.data)}/byten`);
  redirect(`/${area(category.data)}/byten`);
}

/**
 * Meddelande i tråden. `back` kommer från formuläret och används bara som intern sökväg (`safeInternalPath`), aldrig
 * som extern adress. Formuläret töms och sidan laddas om när meddelandet skickats.
 */
export async function messageSwapAction(_prev: SwapFormState, formData: FormData): Promise<SwapFormState> {
  const id = idSchema.safeParse(text(formData, "id"));
  if (!id.success) return { error: "Ogiltig förfrågan. Ladda om sidan." };
  try {
    const s = await requirePermission("notifications:read:own");
    await postSwapMessage(getDb(), toActor(s), id.data, text(formData, "body"));
  } catch (e) {
    return fail(e);
  }
  const back = safeInternalPath(text(formData, "back"), "");
  if (back) revalidatePath(back);
  return {};
}

/** Admins beslut från förfrågans sida. Fel visas i formuläret; lyckat beslut visar "klart" på sidan. */
export async function decideSwapFormAction(_prev: SwapFormState, formData: FormData): Promise<SwapFormState> {
  const id = idSchema.safeParse(text(formData, "id"));
  if (!id.success) return { error: "Ogiltig förfrågan. Ladda om sidan." };
  try {
    const s = await requirePermission("swap:decide");
    await decideSwap(getDb(), toActor(s), id.data, { approve: text(formData, "decision") === "approve", comment: text(formData, "comment").slice(0, 500) || null });
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/admin/passbyten");
  redirect(`/admin/passbyten/${id.data}?klart=1`);
}

export async function decideSwapAction(formData: FormData): Promise<void> {
  const s = await requirePermission("swap:decide");
  const id = text(formData, "id");
  const approve = text(formData, "decision") === "approve";
  let code = "";
  try {
    await decideSwap(getDb(), toActor(s), id, { approve, comment: text(formData, "comment") || null });
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    code = flashErrorCode(e, SWAP_DECISION_ERRORS);
  }
  revalidatePath("/admin/passbyten");
  // Snabbgodkännande från listan: stanna kvar i listan så att man kan ta nästa direkt.
  if (text(formData, "back") === "list") redirect(`/admin/passbyten${code ? `?fel=${code}` : "?klart=1"}`);
  redirect(`/admin/passbyten/${encodeURIComponent(id)}${code ? `?fel=${code}` : "?klart=1"}`);
}
