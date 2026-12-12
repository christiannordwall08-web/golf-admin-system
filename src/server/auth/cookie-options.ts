/**
 * Attribut för sessionscookien. Ingen server-only här så att proxy.ts kan importera den.
 *
 * I drift heter cookien `__Host-golf_session`. Webbläsaren godtar ett `__Host-`-prefix bara om cookien har Secure, Path=/ och ingen Domain,
 * och det gäller även när cookien RADERAS: en radering utan Secure ignoreras och den gamla inloggningen blir kvar. Därför byggs
 * raderingen av samma attribut som skapandet.
 */
export type SessionCookieAttributes = {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: "/";
};

export function sessionCookieAttributes(production: boolean = process.env.NODE_ENV === "production"): SessionCookieAttributes {
  return { httpOnly: true, secure: production, sameSite: "lax", path: "/" };
}

/** Attribut som raderar cookien: tomt värde, utgånget datum, samma Secure/Path som vid skapandet och aldrig Domain. */
export function expiredSessionCookie(production: boolean = process.env.NODE_ENV === "production") {
  return { ...sessionCookieAttributes(production), value: "", expires: new Date(0), maxAge: 0 };
}
