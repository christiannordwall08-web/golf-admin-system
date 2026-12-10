"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { scanLoginUrl } from "@/app/login/skanna/scan-entry";
import { SCAN_PATH_PREFIX } from "@/domain/scan";
import { clockIn, clockOut } from "@/modules/bollplockare/server/clock";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { readSessionToken, setSessionCookie } from "@/server/auth/session-cookie";
import { extendSession } from "@/server/auth/session-store";
import { getDb } from "@/server/db";
import { AppError, UnauthenticatedError } from "@/server/errors";
import { approveMyShift } from "@/server/services/shift-response";
import { getStorage } from "@/server/storage/file-storage";

/**
 * Server Actions för bollplockarens klocka. Varje anrop hämtar användaren och kontrollerar behörighet på servern. Beviset är QR-koden
 * (`token`) som scannats på skylten, och tiden sätts alltid av servern. Ingen position används.
 */
export type ClockActionResult =
  | { ok: true; finished?: { totalMinutes: number; registeredMinutes: number; startedAt: string; endedAt: string; needsReview: boolean; reviewReasons: string[] } }
  | { ok: false; code: string; message: string; secondsUntil?: number };

/**
 * Inloggningen kan ha gått ut medan sidan stått öppen (scanning-inloggningen gäller 15 minuter). Då leds personen till
 * bollplockarnas inloggning med skylten som mål, så att hen kommer tillbaka till samma sida efter inloggningen.
 */
async function session(token: string) {
  try {
    const s = await requirePermission("worktime:clock");
    // Klockan hör till anställdinloggningen, aldrig adminsessionen.
    if (s.context !== "EMPLOYEE") throw new UnauthenticatedError();
    return s;
  } catch (e) {
    if (e instanceof UnauthenticatedError) {
      redirect(token ? scanLoginUrl(`${SCAN_PATH_PREFIX}${encodeURIComponent(token)}`) : "/login/anstalld/bollplockare");
    }
    throw e;
  }
}

const cleanToken = (v: unknown) => String(v ?? "").slice(0, 80);

export async function clockInAction(token: string): Promise<ClockActionResult> {
  const qr = cleanToken(token);
  const s = await session(qr);
  try {
    const r = await clockIn(getDb(), toActor(s), { token: qr });
    // Bara vid lyckat resultat: en ny sidrendering nollställer panelens tillstånd och skulle ta bort felmeddelandet.
    if (r.ok) revalidatePath("/bollplockare");
    // Incheckad: den kortlivade scanning-inloggningen blir en vanlig inloggning (personen stannar inloggad). Även när personen redan
    // var incheckad (ALREADY_ACTIVE): då gick den första incheckningen igenom men svaret kom kanske aldrig fram till telefonen.
    if (r.ok || r.code === "ALREADY_ACTIVE") {
      const sessionToken = await readSessionToken();
      const expiresAt = await extendSession(getDb(), s.sessionId);
      if (sessionToken && expiresAt) await setSessionCookie(sessionToken, expiresAt);
    }
    return r.ok ? { ok: true } : { ok: false, code: r.code, message: r.message, secondsUntil: r.secondsUntil };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, code: e.code, message: e.message };
    throw e;
  }
}

/** Utcheckning: formuläret innehåller koden, personens namn (intyg), och fotot (eller `skipPhoto`). */
export async function clockOutAction(formData: FormData): Promise<ClockActionResult> {
  const qr = cleanToken(formData.get("token"));
  const s = await session(qr);
  const file = formData.get("photo");
  let photo: Uint8Array | null = null;
  if (file instanceof File && file.size > 0) photo = new Uint8Array(await file.arrayBuffer());
  try {
    const r = await clockOut(getDb(), getStorage(), toActor(s), {
      token: qr,
      attestedName: String(formData.get("attestedName") ?? "").slice(0, 100),
      photo,
      skipPhoto: formData.get("skipPhoto") === "1",
    });
    if (r.ok) revalidatePath("/bollplockare"); // inte vid fel: sidan skulle då laddas om och formuläret/felet försvinna
    if (!r.ok) return { ok: false, code: r.code, message: r.message };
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
