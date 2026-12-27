import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { type Permission, type WorkCategory, can, homeFor } from "@/domain/roles";
import { getDb } from "@/server/db";
import { ForbiddenError, UnauthenticatedError } from "@/server/errors";
import { readSessionToken } from "./session-cookie";
import { type SessionUser, validateSession } from "./session-store";
import { TWO_FACTOR_REQUIRED_MESSAGE, isAdminTwoFactorRequired } from "./two-factor-policy";

/**
 * DATA ACCESS LAYER för autentisering. Alla sidor, layouts, Server Actions och Route Handlers
 * hämtar användaren HÄR – aldrig genom att lita på cookies, URL:er eller formulärfält.
 * proxy.ts gör bara en optimistisk kontroll; den här filen är den riktiga kontrollen.
 *
 * TVÅ INLOGGNINGAR: en session är antingen en ADMIN-session eller en EMPLOYEE-session och kan
 * bara använda den egna panelen, även om samma person har båda sorters åtkomst.
 */

/** Aktuell användare (cachas under ett och samma anrop). null = ej inloggad. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const token = await readSessionToken();
  return validateSession(getDb(), token);
});

/** Sessionens egen startsida. */
export function homeOf(session: SessionUser): string {
  return homeFor(session.context, session.user.primaryCategory, session.user.employments.map((e) => e.category));
}

/** För sidor/layouts: skickar ej inloggade till inloggningsvalet. */
export async function requireUser(): Promise<SessionUser> {
  const session = await getSessionUser();
  if (!session) redirect("/login");
  return session;
}

/** Den enda adminsidan som nås utan tvåfaktor när systemet kräver det (där slår man på den). */
export const ADMIN_ACCOUNT_PATH = "/admin/konto";

/**
 * Adminpanelen: kräver en ADMIN-session. Anställdsession studsas till sin egen startsida.
 * Kräver systemet tvåfaktor (`REQUIRE_ADMIN_2FA=true`) och har administratören inte slagit på den skickas hen till
 * Mitt konto. Kontrollen görs HÄR och inte bara i layouten, eftersom Next.js inte kör om layouts vid navigering i appen:
 * varje adminsida och åtgärd som anropar requireAdminArea() omfattas. Undantaget är Mitt konto, som känns igen på
 * sökvägen proxy.ts sätter (x-pathname; proxyn skriver alltid över klientens värde för /admin/**).
 * Använd hellre requireAdminAccountArea() på Mitt konto, så behövs inte sökvägen.
 */
export async function requireAdminArea(): Promise<SessionUser> {
  const session = await requireUser();
  if (session.context !== "ADMIN") redirect(homeOf(session));
  if (mustSetUpTwoFactor(session) && (await headers()).get("x-pathname") !== ADMIN_ACCOUNT_PATH) redirect(ADMIN_ACCOUNT_PATH);
  return session;
}

/** Mitt konto i adminpanelen (och dess åtgärder): ADMIN-session, men nås även utan tvåfaktor så att den kan slås på. */
export async function requireAdminAccountArea(): Promise<SessionUser> {
  const session = await requireUser();
  if (session.context !== "ADMIN") redirect(homeOf(session));
  return session;
}

/**
 * Anställdpanelen för en arbetskategori: kräver en EMPLOYEE-session OCH en aktiv anställning i just
 * den kategorin. Returnerar den anställning (`employee`) som panelen visar data för.
 */
export async function requireEmployeeArea(
  category: WorkCategory,
): Promise<{ session: SessionUser; employee: { id: string; category: WorkCategory } }> {
  const session = await requireUser();
  if (session.context !== "EMPLOYEE") redirect(homeOf(session));
  const employee = session.user.employments.find((e) => e.category === category);
  if (!employee) redirect(homeOf(session));
  return { session, employee };
}

/**
 * Den samlade anställdvyn (`/anstalld`) för den som jobbar på båda ställena. Har man bara en arbetsplats
 * skickas man till den arbetsplatsens egen panel.
 */
export async function requireCombinedEmployeeArea(): Promise<SessionUser> {
  const session = await requireUser();
  if (session.context !== "EMPLOYEE") redirect(homeOf(session));
  if (session.user.employments.length < 2) redirect(homeOf(session));
  return session;
}

/** Måste den här sessionen först slå på tvåfaktor? (Bara admininloggning, och bara när `REQUIRE_ADMIN_2FA=true`.) */
export const mustSetUpTwoFactor = (session: SessionUser): boolean =>
  session.context === "ADMIN" && !session.user.twoFactorEnabled && isAdminTwoFactorRequired();

/**
 * För Server Actions och Route Handlers: kastar i stället för att omdirigera, så att
 * ett API-anrop aldrig kan lyckas utan behörighet. Behörighet följer SESSIONENS roll.
 */
export async function requirePermission(permission: Permission): Promise<SessionUser> {
  const session = await getSessionUser();
  if (!session) throw new UnauthenticatedError();
  if (!can(session.user.actingRole, permission)) throw new ForbiddenError();
  if (mustSetUpTwoFactor(session)) throw new ForbiddenError(TWO_FACTOR_REQUIRED_MESSAGE);
  return session;
}

/**
 * För Route Handlers (filer, export): sessionen, eller ett färdigt svar (401 utan inloggning, 403 för en adminsession som
 * måste slå på tvåfaktor). Behörigheten kontrolleras sedan som vanligt med `can(...)`.
 */
export async function routeSession(): Promise<{ session: SessionUser; response?: never } | { session?: never; response: Response }> {
  const session = await getSessionUser();
  if (!session) return { response: new Response("Unauthorized", { status: 401 }) };
  if (mustSetUpTwoFactor(session)) return { response: new Response("Slå på tvåfaktor under Mitt konto först", { status: 403 }) };
  return { session };
}

/** Aktören (för tjänster och frågor) från sessionen: `role` är sessionens roll, inte kontots. */
export function toActor(session: SessionUser): { id: string; role: SessionUser["user"]["actingRole"] } {
  return { id: session.user.id, role: session.user.actingRole };
}
