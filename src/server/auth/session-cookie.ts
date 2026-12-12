import "server-only";
import { cookies } from "next/headers";
import { SESSION_COOKIE_NAME } from "./constants";
import { expiredSessionCookie, sessionCookieAttributes } from "./cookie-options";

export async function readSessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE_NAME)?.value;
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(SESSION_COOKIE_NAME, token, { ...sessionCookieAttributes(), expires: expiresAt });
}

export async function clearSessionCookie(): Promise<void> {
  // Inte cookies().delete(): den skickar ingen Secure och __Host--cookien skulle då bli kvar i webbläsaren (se cookie-options.ts).
  const { value, ...attributes } = expiredSessionCookie();
  (await cookies()).set(SESSION_COOKIE_NAME, value, attributes);
}
