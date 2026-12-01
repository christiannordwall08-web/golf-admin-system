"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { PositionSample } from "@/modules/bollplockare/domain/tracking";
import { clockIn, clockOut } from "@/modules/bollplockare/server/clock";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError, UnauthenticatedError } from "@/server/errors";
import { approveMyShift } from "@/server/services/shift-response";
import { redirect } from "next/navigation";

/**
 * Server Actions för bollplockarens klocka. Varje anrop hämtar användaren och kontrollerar behörighet på servern;
 * klienten kan bara skicka EN mätning vid incheckning och EN vid utcheckning. Tiden sätts alltid av servern (klientens `fixAtMs` används bara för att se om en mätning är gammal).
 */
const sampleSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("position"),
    lat: z.number().finite(),
    lng: z.number().finite(),
    accuracyM: z.number().finite().min(0).max(100_000),
    fixAtMs: z.number().finite().nullable().optional(),
  }),
  z.object({ kind: z.literal("problem"), problem: z.enum(["DENIED", "UNAVAILABLE", "TIMEOUT"]) }),
]);
export type SampleInput = z.input<typeof sampleSchema>;

function toSample(input: unknown): PositionSample | null {
  const p = sampleSchema.safeParse(input);
  if (!p.success) return null;
  return p.data.kind === "position"
    ? { kind: "position", lat: p.data.lat, lng: p.data.lng, accuracyM: p.data.accuracyM, fixAt: p.data.fixAtMs ? new Date(p.data.fixAtMs) : null }
    : { kind: "problem", problem: p.data.problem };
}

export type ClockActionResult =
  | { ok: true; finished?: { totalMinutes: number; registeredMinutes: number; startedAt: string; endedAt: string; needsReview: boolean; reviewReasons: string[] } }
  | { ok: false; code: string; message: string; secondsUntil?: number; distanceM?: number };

async function session() {
  try {
    const s = await requirePermission("worktime:clock");
    // Klockan hör till anställdinloggningen, aldrig adminsessionen.
    if (s.context !== "EMPLOYEE") throw new UnauthenticatedError();
    return s;
  } catch (e) {
    if (e instanceof UnauthenticatedError) redirect("/login");
    throw e;
  }
}

const bad: ClockActionResult = { ok: false, code: "INVALID", message: "Ogiltig position. Försök igen." };

export async function clockInAction(input: SampleInput): Promise<ClockActionResult> {
  const s = await session();
  const sample = toSample(input);
  if (!sample) return bad;
  try {
    const r = await clockIn(getDb(), toActor(s), { sample });
    // Bara vid lyckat resultat: en ny sidrendering nollställer panelens tillstånd och skulle ta bort felmeddelandet.
    if (r.ok) revalidatePath("/bollplockare");
    return r.ok ? { ok: true } : { ok: false, code: r.code, message: r.message, secondsUntil: r.secondsUntil, distanceM: r.distanceM };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, code: e.code, message: e.message };
    throw e;
  }
}

const awaySchema = z.object({ endedAtTime: z.string().max(10), note: z.string().max(500) });
export type AwayInput = z.input<typeof awaySchema>;

export async function clockOutAction(input: SampleInput, away?: AwayInput): Promise<ClockActionResult> {
  const s = await session();
  const sample = toSample(input);
  if (!sample) return bad;
  const parsedAway = away === undefined ? undefined : awaySchema.safeParse(away);
  if (parsedAway && !parsedAway.success) return { ok: false, code: "INVALID", message: "Ogiltiga uppgifter. Försök igen." };
  try {
    const r = await clockOut(getDb(), toActor(s), { sample, away: parsedAway?.data });
    if (r.ok) revalidatePath("/bollplockare"); // inte vid fel: sidan skulle då laddas om och formuläret/felet försvinna
    if (!r.ok) return { ok: false, code: r.code, message: r.message, distanceM: r.distanceM };
    return { ok: true, finished: { totalMinutes: r.totalMinutes, registeredMinutes: r.registeredMinutes, startedAt: r.startedAt.toISOString(), endedAt: r.endedAt.toISOString(), needsReview: r.needsReview, reviewReasons: r.reviewReasons } };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, code: e.code, message: e.message };
    throw e;
  }
}

export async function approveShiftAction(formData: FormData): Promise<void> {
  const s = await requirePermission("shift:respond:own");
  const id = formData.get("shiftId");
  if (typeof id === "string" && id) await approveMyShift(getDb(), toActor(s), id);
  revalidatePath("/bollplockare/schema");
  revalidatePath("/bollplockare");
}
