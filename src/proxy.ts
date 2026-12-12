import { type NextRequest, NextResponse } from "next/server";
import { SCAN_LOGGED_IN_PARAM, isScanPath } from "@/domain/scan";
import { SESSION_COOKIE_NAME } from "@/server/auth/constants";
import { expiredSessionCookie } from "@/server/auth/cookie-options";

/**
 * OPTIMISTISK förkontroll: skickar anrop utan sessionscookie till inloggningen.
 * Detta är INTE säkerhet. Varje layout, Server Action och Route Handler verifierar
 * sessionen och rollen mot databasen via src/server/auth/current-user.ts.
 */
export function proxy(request: NextRequest) {
  // Skyltens QR-kod: varje scanning börjar med en ny inloggning. Den som redan är inloggad loggas ut här (kakan tas bort)
  // och får logga in igen. Efter inloggningen kommer man tillbaka med ?inloggad=1 och släpps då igenom.
  // Den kortlivade scanning-inloggningen blir en vanlig inloggning först när personen trycker Checka in.
  if (isScanPath(request.nextUrl.pathname) && !request.nextUrl.searchParams.has(SCAN_LOGGED_IN_PARAM)) {
    const login = new URL("/login/anstalld/bollplockare", request.url);
    login.searchParams.set("next", request.nextUrl.pathname);
    const response = NextResponse.redirect(login);
    const { value, ...attributes } = expiredSessionCookie(); // __Host--cookien kräver Secure även vid radering
    response.cookies.set(SESSION_COOKIE_NAME, value, attributes);
    return response;
  }
  if (request.cookies.has(SESSION_COOKIE_NAME)) {
    // Sökvägen skickas vidare så att layouts kan veta var man är (används för att leda administratörer utan tvåfaktor till Mitt konto).
    const headers = new Headers(request.headers);
    headers.set("x-pathname", request.nextUrl.pathname);
    return NextResponse.next({ request: { headers } });
  }

  const login = new URL("/login", request.url);
  login.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/admin/:path*", "/golfshop/:path*", "/bollplockare/:path*", "/anstalld/:path*", "/notiser/:path*"],
};
