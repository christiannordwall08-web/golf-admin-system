import { type NextRequest, NextResponse } from "next/server";
import { SCAN_LOGGED_IN_PARAM, isScanPath } from "@/domain/scan";
import { SESSION_COOKIE_NAME } from "@/server/auth/constants";

/**
 * OPTIMISTISK förkontroll: skickar anrop utan sessionscookie till inloggningen.
 * Detta är INTE säkerhet. Varje layout, Server Action och Route Handler verifierar
 * sessionen och rollen mot databasen via src/server/auth/current-user.ts.
 */
export function proxy(request: NextRequest) {
  // Skyltens QR-kod: varje scanning börjar med en ny inloggning. Proxyn rör inte kakan själv (den kan inte återkalla sessionen i
  // databasen, och en borttagning här skulle sakna `Secure`, som `__Host-`-kakan kräver i drift). Den som har en kaka skickas till
  // /login/skanna, som loggar ut på servern (se src/app/login/skanna/route.ts). Efter inloggningen kommer man tillbaka med
  // ?inloggad=1 och släpps då igenom. Den kortlivade scanning-inloggningen blir en vanlig inloggning först när personen trycker Checka in.
  if (isScanPath(request.nextUrl.pathname) && !request.nextUrl.searchParams.has(SCAN_LOGGED_IN_PARAM)) {
    const hasCookie = request.cookies.has(SESSION_COOKIE_NAME);
    const target = new URL(hasCookie ? "/login/skanna" : "/login/anstalld/bollplockare", request.url);
    target.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(target);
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
