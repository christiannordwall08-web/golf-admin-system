import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientIpFromForwarded, clientIpFromHeaders, trustedProxyCount } from "@/server/auth/client-ip";
import { expiredSessionCookie, sessionCookieAttributes } from "@/server/auth/cookie-options";

describe("sessionscookiens attribut (__Host--reglerna)", () => {
  it("i drift: Secure, Path=/, ingen Domain, både vid skapande och vid radering", () => {
    const set = sessionCookieAttributes(true);
    const del = expiredSessionCookie(true);
    for (const c of [set, del]) {
      expect(c).toMatchObject({ secure: true, path: "/", httpOnly: true, sameSite: "lax" });
      expect(c).not.toHaveProperty("domain");
    }
    expect(del.value).toBe("");
    expect(del.maxAge).toBe(0);
    expect(del.expires.getTime()).toBe(0);
  });

  it("i utveckling oförändrat: inte Secure (annars når cookien inte http://localhost)", () => {
    expect(sessionCookieAttributes(false).secure).toBe(false);
    expect(expiredSessionCookie(false)).toMatchObject({ secure: false, path: "/" });
  });
});

describe("klientens IP bakom proxy (X-Forwarded-For läses från höger)", () => {
  const trusted = { TRUST_PROXY: "true" };
  it("ingen adress utan TRUST_PROXY=true: rubrikerna går inte att lita på", () => {
    expect(clientIpFromForwarded("1.2.3.4", "5.6.7.8", {})).toBeNull();
    expect(clientIpFromForwarded("1.2.3.4", null, { TRUST_PROXY: "false" })).toBeNull();
  });

  it("en proxy: adressen längst till höger, så att en förfalskad vänsterdel inte spelar roll", () => {
    expect(clientIpFromForwarded("9.9.9.9", null, trusted)).toBe("9.9.9.9");
    expect(clientIpFromForwarded("6.6.6.6, 7.7.7.7, 203.0.113.5", null, trusted)).toBe("203.0.113.5");
  });

  it("flera proxyar: den N:te från höger med TRUSTED_PROXY_COUNT", () => {
    const env = { ...trusted, TRUSTED_PROXY_COUNT: "2" };
    expect(clientIpFromForwarded("6.6.6.6, 203.0.113.5, 10.0.0.2", null, env)).toBe("203.0.113.5");
    expect(clientIpFromForwarded("203.0.113.5", null, env)).toBe("203.0.113.5"); // färre än väntat: aldrig utanför listan
  });

  it("ogiltigt antal proxyar ger standardvärdet 1; x-real-ip bara om X-Forwarded-For saknas", () => {
    for (const v of ["0", "-1", "abc", "", "99"]) expect(trustedProxyCount({ TRUSTED_PROXY_COUNT: v })).toBe(1);
    expect(clientIpFromForwarded(null, "5.6.7.8", trusted)).toBe("5.6.7.8");
    expect(clientIpFromForwarded("1.1.1.1", "5.6.7.8", trusted)).toBe("1.1.1.1");
    expect(clientIpFromForwarded(null, null, trusted)).toBeNull();
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": "6.6.6.6, 8.8.8.8" }), trusted)).toBe("8.8.8.8");
  });
});

// --- Tvåfaktorskravet gäller på alla vägar, inte bara i layouten ---------------------------------------------------------

type FakeSession = { context: "ADMIN" | "EMPLOYEE"; sessionId: string; user: { id: string; actingRole: "ADMIN" | "GOLFSHOP"; twoFactorEnabled: boolean; employments: never[]; primaryCategory: null } };
const adminWithout2fa: FakeSession = { context: "ADMIN", sessionId: "s", user: { id: "u1", actingRole: "ADMIN", twoFactorEnabled: false, employments: [], primaryCategory: null } };
const adminWith2fa: FakeSession = { ...adminWithout2fa, user: { ...adminWithout2fa.user, twoFactorEnabled: true } };

let current: FakeSession | null = null;
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/server/auth/session-cookie", () => ({ readSessionToken: async () => "tok" }));
vi.mock("@/server/auth/session-store", () => ({ validateSession: async () => current }));
vi.mock("@/server/db", () => ({ getDb: () => ({}) }));
vi.mock("@/server/services/daily-closing", () => ({ readClosingImage: async () => ({ bytes: new Uint8Array([1]), mimeType: "image/jpeg", filename: "x.jpg" }) }));
vi.mock("@/server/services/closing-export", () => ({ buildClosingPdf: async () => ({ pdf: new Uint8Array([1]), filename: "x.pdf" }) }));
vi.mock("@/modules/bollplockare/server/photo", () => ({ readWorkPhoto: async () => ({ bytes: new Uint8Array([1]), mimeType: "image/jpeg", filename: "x.jpg" }) }));
vi.mock("@/server/storage/file-storage", () => ({ getStorage: () => ({}) }));

describe("REQUIRE_ADMIN_2FA gäller sidor, serveråtgärder och API-vägar", () => {
  beforeEach(() => {
    current = adminWithout2fa;
    vi.stubEnv("REQUIRE_ADMIN_2FA", "true");
    vi.stubEnv("DEV_PREVIEW", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("adminsidor: omdirigeras till Mitt konto, men Mitt konto själv (allowWithoutTwoFactor) kräver inte tvåfaktor (ingen slinga)", async () => {
    const { requireAdminArea, TWO_FACTOR_SETUP_PATH } = await import("@/server/auth/current-user");
    await expect(requireAdminArea()).rejects.toThrow(`REDIRECT:${TWO_FACTOR_SETUP_PATH}`);
    await expect(requireAdminArea({ allowWithoutTwoFactor: true })).resolves.toMatchObject({ context: "ADMIN" });
    expect(TWO_FACTOR_SETUP_PATH).toBe("/admin/konto");
  });

  it("serveråtgärder (requirePermission) nekas utan tvåfaktor, släpps in med", async () => {
    const { requirePermission } = await import("@/server/auth/current-user");
    await expect(requirePermission("employees:write")).rejects.toThrow(/tvåfaktor/);
    current = adminWith2fa;
    await expect(requirePermission("employees:write")).resolves.toMatchObject({ context: "ADMIN" });
  });

  it("API-vägarna (dagsavslut bild/pdf, bollplockarfoto) svarar 403 utan tvåfaktor och 200 med", async () => {
    const bild = await import("@/app/api/dagsavslut/[id]/bild/route");
    const pdf = await import("@/app/api/dagsavslut/[id]/pdf/route");
    const foto = await import("@/app/api/bollplockare/pass/[id]/foto/route");
    const ctx = { params: Promise.resolve({ id: "x" }) };
    const req = new Request("http://localhost/api/x");
    for (const get of [bild.GET, pdf.GET, foto.GET]) {
      expect((await get(req, ctx)).status).toBe(403);
    }
    current = adminWith2fa;
    for (const get of [bild.GET, pdf.GET, foto.GET]) {
      expect((await get(req, ctx)).status).toBe(200);
    }
    current = null;
    for (const get of [bild.GET, pdf.GET, foto.GET]) {
      expect((await get(req, ctx)).status).toBe(401);
    }
  });

  it("standardbeteendet när variabeln är av är oförändrat: admin utan tvåfaktor släpps in överallt", async () => {
    vi.stubEnv("REQUIRE_ADMIN_2FA", "");
    const { requireAdminArea, requirePermission } = await import("@/server/auth/current-user");
    await expect(requireAdminArea()).resolves.toMatchObject({ context: "ADMIN" });
    await expect(requirePermission("employees:write")).resolves.toMatchObject({ context: "ADMIN" });
    const bild = await import("@/app/api/dagsavslut/[id]/bild/route");
    expect((await bild.GET(new Request("http://localhost/api/x"), { params: Promise.resolve({ id: "x" }) })).status).toBe(200);
  });

  it("en anställdsession berörs inte av kravet", async () => {
    current = { ...adminWithout2fa, context: "EMPLOYEE", user: { ...adminWithout2fa.user, actingRole: "GOLFSHOP" } };
    const bild = await import("@/app/api/dagsavslut/[id]/bild/route");
    expect((await bild.GET(new Request("http://localhost/api/x"), { params: Promise.resolve({ id: "x" }) })).status).toBe(200);
  });
});
