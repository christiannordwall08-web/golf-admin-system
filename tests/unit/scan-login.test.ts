import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { isScanPath, scanLoggedInPath } from "@/domain/scan";
import { SESSION_COOKIE_NAME } from "@/server/auth/constants";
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
  it("redan inloggad: loggas ut (kakan tas bort) och får logga in igen", () => {
    const res = proxy(req("/bollplockare/checka/abc", true));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login/anstalld/bollplockare");
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE_NAME}=;`);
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
