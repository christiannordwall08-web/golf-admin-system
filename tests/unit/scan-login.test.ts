import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { isScanPath, scanLoggedInPath } from "@/domain/scan";
import { SESSION_COOKIE_NAME } from "@/server/auth/constants";
import { FRESH_LOGIN_MS, decideScanEntry, scanLoginUrl } from "@/app/login/skanna/scan-entry";
import { opensAfterSessionEnds } from "@/app/bollplockare/_components/clock-labels";
import { expiredSessionCookie, sessionCookieAttributes } from "@/server/auth/session-cookie";
import { proxy } from "@/proxy";

describe("scanningssidans sökväg", () => {
  it("känner igen skyltens sida (med eller utan fråga) men inget annat", () => {
    expect(isScanPath("/bollplockare/checka/abc123")).toBe(true);
    expect(isScanPath("/bollplockare/checka/abc123?inloggad=1")).toBe(true);
    expect(isScanPath("/bollplockare/checka/")).toBe(false);
    expect(isScanPath("/bollplockare")).toBe(false);
    expect(isScanPath("/admin/bollplockare/skylt")).toBe(false);
    expect(isScanPath(undefined)).toBe(false);
  });
  it("lägger på ?inloggad=1 utan att dubbla frågan", () => {
    expect(scanLoggedInPath("/bollplockare/checka/abc")).toBe("/bollplockare/checka/abc?inloggad=1");
    expect(scanLoggedInPath("/bollplockare/checka/abc?x=1")).toBe("/bollplockare/checka/abc?inloggad=1");
  });
});

function req(path: string, withCookie: boolean) {
  return new NextRequest(`http://localhost:3002${path}`, { headers: withCookie ? { cookie: `${SESSION_COOKIE_NAME}=en-token` } : {} });
}

describe("proxy vid scanning av skylten", () => {
  it("utan inloggning: direkt till bollplockarnas inloggning", () => {
    const res = proxy(req("/bollplockare/checka/abc", false));
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/login/anstalld/bollplockare");
    expect(to.searchParams.get("next")).toBe("/bollplockare/checka/abc");
  });
  it("redan inloggad: till /login/skanna som loggar ut på servern; proxyn rör inte kakan själv", () => {
    const res = proxy(req("/bollplockare/checka/abc", true));
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/login/skanna");
    expect(to.searchParams.get("next")).toBe("/bollplockare/checka/abc");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
  it("direkt efter inloggningen (?inloggad=1) släpps man igenom", () => {
    const res = proxy(req("/bollplockare/checka/abc?inloggad=1", true));
    expect(res.headers.get("location")).toBeNull();
  });
  it("övriga bollplockarsidor kräver fortfarande bara inloggning, ingen utloggning", () => {
    expect(proxy(req("/bollplockare", true)).headers.get("location")).toBeNull();
    expect(new URL(proxy(req("/bollplockare", false)).headers.get("location")!).pathname).toBe("/login");
  });
});

describe("utloggning vid scanning (/login/skanna)", () => {
  const now = new Date("2026-12-09T17:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  it("utan session: till inloggningen med skylten som mål", () => {
    expect(decideScanEntry("/bollplockare/checka/abc", null, now)).toEqual({ kind: "LOGIN", next: "/bollplockare/checka/abc", logout: false });
  });
  it("gammal anställdsession: loggas ut och får logga in igen", () => {
    expect(decideScanEntry("/bollplockare/checka/abc", { context: "EMPLOYEE", createdAt: ago(2 * 60 * 60 * 1000) }, now)).toEqual({
      kind: "LOGIN",
      next: "/bollplockare/checka/abc",
      logout: true,
    });
  });
  it("nyss inloggad (till exempel med inloggningslapp): släpps igenom, ingen ny inloggning", () => {
    expect(decideScanEntry("/bollplockare/checka/abc", { context: "EMPLOYEE", createdAt: ago(60 * 1000) }, now)).toEqual({
      kind: "PASS",
      to: "/bollplockare/checka/abc?inloggad=1",
    });
    expect(decideScanEntry("/bollplockare/checka/abc", { context: "EMPLOYEE", createdAt: ago(FRESH_LOGIN_MS) }, now).kind).toBe("LOGIN");
  });
  it("adminsession: loggas aldrig ut av skyltens adress", () => {
    expect(decideScanEntry("/bollplockare/checka/abc", { context: "ADMIN", createdAt: ago(5 * 60 * 60 * 1000) }, now)).toEqual({ kind: "ADMIN" });
  });
  it("bara skyltens sökväg godtas som mål", () => {
    for (const bad of [null, "", "https://evil.example/bollplockare/checka/x", "//evil.example/bollplockare/checka/x", "/admin", "/bollplockare/checka/"]) {
      expect(decideScanEntry(bad, null, now)).toEqual({ kind: "INVALID" });
    }
    expect(decideScanEntry("/bollplockare/checka/abc?inloggad=1", null, now)).toEqual({ kind: "LOGIN", next: "/bollplockare/checka/abc", logout: false });
  });
  it("inloggningsadressen tar med skylten", () => {
    expect(scanLoginUrl("/bollplockare/checka/abc")).toBe("/login/anstalld/bollplockare?next=%2Fbollplockare%2Fchecka%2Fabc");
  });
});

describe("sessionskakan tas bort med samma attribut som den sattes med", () => {
  it("i drift: Secure, Path=/, ingen Domain (krävs för __Host-kakan)", () => {
    const c = expiredSessionCookie(true);
    expect(c).toMatchObject({ value: "", secure: true, httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
    expect(c.expires.getTime()).toBe(0);
    expect(c).not.toHaveProperty("domain");
    expect(sessionCookieAttributes(true)).toEqual({ httpOnly: true, secure: true, sameSite: "lax", path: "/" });
  });
  it("Next skriver då en Set-Cookie med Secure för __Host-kakan", async () => {
    const { NextResponse } = await import("next/server");
    const res = NextResponse.redirect("https://golf.example/login");
    res.cookies.set({ ...expiredSessionCookie(true), name: "__Host-golf_session" });
    const header = res.headers.get("set-cookie") ?? "";
    expect(header).toMatch(/^__Host-golf_session=;/);
    expect(header).toMatch(/Secure/i);
    expect(header).toMatch(/Path=\//);
    expect(header).not.toMatch(/Domain=/i);
  });
  it("lokalt (http) utan Secure", () => {
    expect(expiredSessionCookie(false).secure).toBe(false);
  });
});

describe("nedräkning till incheckning och scanning-inloggningens livslängd", () => {
  const serverNow = "2026-12-09T17:00:00.000Z";
  const expires = "2026-12-09T17:15:00.000Z"; // 15 minuter kvar
  it("öppnar inom inloggningens tid: räkna ner", () => {
    expect(opensAfterSessionEnds(10 * 60, serverNow, expires)).toBe(false);
  });
  it("öppnar efter att inloggningen gått ut: be personen komma tillbaka", () => {
    expect(opensAfterSessionEnds(40 * 60, serverNow, expires)).toBe(true);
    expect(opensAfterSessionEnds(14.5 * 60, serverNow, expires)).toBe(true); // en minuts marginal
  });
  it("utan känd utgångstid: räkna ner som förut", () => {
    expect(opensAfterSessionEnds(40 * 60, serverNow, undefined)).toBe(false);
  });
});

describe("proxyn i drift (__Host-kakan)", () => {
  it("skickar den inloggade till /login/skanna och lämnar kakan åt servern", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    try {
      const { proxy: prodProxy } = await import("@/proxy");
      const { SESSION_COOKIE_NAME: prodName } = await import("@/server/auth/constants");
      expect(prodName).toBe("__Host-golf_session");
      const res = prodProxy(new NextRequest("https://golf.example/bollplockare/checka/abc", { headers: { cookie: `${prodName}=en-token` } }));
      expect(new URL(res.headers.get("location")!).pathname).toBe("/login/skanna");
      expect(res.headers.get("set-cookie")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
