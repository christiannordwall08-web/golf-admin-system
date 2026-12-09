import "server-only";
import { cookies } from "next/headers";
import { SESSION_COOKIE_NAME } from "./constants";

/**
 * Kakans attribut. Samma attribut måste användas när kakan tas bort: i drift heter den `__Host-golf_session`, och webbläsaren
 * godtar bara en `Set-Cookie` med `__Host-`-prefix om den har `Secure`, `Path=/` och ingen `Domain` (gäller även borttagning).
 */
export function sessionCookieAttributes(production = process.env.NODE_ENV === "production") {
  return { httpOnly: true, secure: production, sameSite: "lax" as const, path: "/" };
}

/** En utgången kaka med samma namn och attribut som den riktiga: tar bort sessionskakan i webbläsaren. */
export function expiredSessionCookie(production = process.env.NODE_ENV === "production") {
  return {
    name: SESSION_COOKIE_NAME,
    value: "",
    ...sessionCookieAttributes(production),
    expires: new Date(0),
    maxAge: 0,
  };
}

export async function readSessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE_NAME)?.value;
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(SESSION_COOKIE_NAME, token, { ...sessionCookieAttributes(), expires: expiresAt });
}

/** Tar bort kakan. `cookies().delete(namn)` skriver ingen `Secure` och fungerar därför inte för `__Host-`-kakan i drift. */
export async function clearSessionCookie(): Promise<void> {
  (await cookies()).set(expiredSessionCookie());
}
