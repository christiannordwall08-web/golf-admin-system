"use server";

import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { isPathAllowedForContext, safeInternalPath } from "@/domain/roles";
import { isScanPath, scanLoggedInPath } from "@/domain/scan";
import { getDb } from "@/server/db";
import { PREVIEW_COOKIE, findPreviewProfile, isDevPreviewEnabled, isPreviewDemoData } from "@/server/dev-preview";
import { createPreviewProfile, normalizePersonName } from "@/server/dev-preview-profile";
import { startPreviewSession } from "@/server/dev-preview-session";
import { createPreviewTestShift } from "@/server/dev-preview-shift";
import { ValidationError } from "@/server/errors";

export type CreateProfileState = { error?: string; firstName?: string; lastName?: string };

const schema = z.object({ firstName: z.string().max(80), lastName: z.string().max(80) });

/** Förhandsvisning: skapar testprofilen (admin + anställd i båda grupperna) från bara för- och efternamn. */
export async function createPreviewProfileAction(_prev: CreateProfileState, formData: FormData): Promise<CreateProfileState> {
  if (!isDevPreviewEnabled()) notFound();
  const parsed = schema.safeParse({ firstName: formData.get("firstName"), lastName: formData.get("lastName") });
  const firstName = parsed.success ? parsed.data.firstName : "";
  const lastName = parsed.success ? parsed.data.lastName : "";
  if (!parsed.success) return { error: "Fyll i förnamn och efternamn.", firstName, lastName };

  let userId: string;
  try {
    ({ userId } = await createPreviewProfile(getDb(), { firstName, lastName, demoData: isPreviewDemoData() }));
  } catch (e) {
    if (e instanceof ValidationError) return { error: e.message, firstName, lastName };
    throw e;
  }
  (await cookies()).set(PREVIEW_COOKIE, userId, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30 });
  // Vidare till det första valet (Admin eller Anställd), som vid riktig inloggning.
  redirect("/login");
}

/**
 * UTVECKLING: lägger in ett publicerat bollplockarpass åt testkontot idag och låter rangen "stänga" om 15 minuter,
 * så att incheckning med QR-koden är öppen just nu. Finns bara i lokalt förhandsvisningsläge och kräver testprofilen.
 */
export async function createTestShiftAction(): Promise<void> {
  if (!isDevPreviewEnabled()) notFound();
  const db = getDb();
  const p = await findPreviewProfile(db, (await cookies()).get(PREVIEW_COOKIE)?.value);
  if (!p) redirect("/dev");
  if (!(await createPreviewTestShift(db, p.id))) redirect("/dev?saknas=1");
  redirect("/dev?klart=1");
}

export type PreviewScanLoginState = { error?: string; firstName?: string; lastName?: string };

const scanLoginSchema = z.object({ firstName: z.string().max(80), lastName: z.string().max(80), next: z.string().max(500).optional() });

/**
 * UTVECKLING (bara lokal förhandsvisning): inloggningen efter scanning av skyltens QR-kod. Man skriver förnamn, efternamn
 * och en PIN-kod och släpps in oavsett vad som står i PIN-fältet; PIN-koden kontrolleras inte alls i testläget.
 * Det går aldrig att logga in som en riktig person den vägen: det skapas eller hämtas ett testkonto (isTestData, @demo.test)
 * och en importerad anställning tas aldrig över. Personen får ett pass idag så att knappen Checka in finns.
 */
export async function previewScanLoginAction(_prev: PreviewScanLoginState, formData: FormData): Promise<PreviewScanLoginState> {
  if (!isDevPreviewEnabled()) notFound();
  const parsed = scanLoginSchema.safeParse({ firstName: formData.get("firstName"), lastName: formData.get("lastName"), next: formData.get("next") || undefined });
  const firstName = parsed.success ? parsed.data.firstName : "";
  const lastName = parsed.success ? parsed.data.lastName : "";
  if (!parsed.success) return { error: "Fyll i förnamn och efternamn.", firstName, lastName };
  const first = normalizePersonName(firstName);
  const last = normalizePersonName(lastName);
  if (!first || !last) return { error: "Fyll i förnamn och efternamn (bara bokstäver).", firstName, lastName };

  const db = getDb();
  // Samma namn igen = samma testkonto (ingen ny person varje gång).
  const existing = await db.user.findFirst({
    where: { isTestData: true, isActive: true, role: "ADMIN", email: { endsWith: "@demo.test" }, name: { equals: `${first} ${last}`, mode: "insensitive" } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  const userId = existing?.id ?? (await createPreviewProfile(db, { firstName: first, lastName: last, demoData: false, adopt: false })).userId;

  (await cookies()).set(PREVIEW_COOKIE, userId, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30 });
  const home = await startPreviewSession(db, userId, "bollplockare", { scan: isScanPath(parsed.data.next) });
  if (!home) return { error: "Testkontot saknar bollplockaranställning.", firstName, lastName };
  await createPreviewTestShift(db, userId, { onlyIfNeeded: true });
  const next = safeInternalPath(parsed.data.next, home);
  if (!isPathAllowedForContext("EMPLOYEE", next)) redirect(home);
  redirect(isScanPath(next) ? scanLoggedInPath(next) : next);
}
