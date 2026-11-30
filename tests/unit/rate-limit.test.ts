import { describe, expect, it } from "vitest";
import { FailureLimiter, LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS, limiterKey } from "@/server/auth/rate-limit";
import { isAdminTwoFactorRequired } from "@/server/auth/two-factor-policy";

describe("begränsning av felaktiga inloggningar per anslutning", () => {
  it("blockerar först efter gränsen, släpper efter fönstret, och räknar adresser var för sig", () => {
    const l = new FailureLimiter(3, 1000);
    for (let i = 0; i < 2; i++) l.recordFailure("1.1.1.1", i);
    expect(l.isBlocked("1.1.1.1", 10)).toBe(false);
    l.recordFailure("1.1.1.1", 10);
    expect(l.isBlocked("1.1.1.1", 11)).toBe(true);
    expect(l.isBlocked("2.2.2.2", 11)).toBe(false);
    expect(l.minutesLeft("1.1.1.1", 11)).toBe(1);
    expect(l.isBlocked("1.1.1.1", 1001)).toBe(false); // fönstret har gått ut (första felet + 1000 ms)
  });

  it("en lyckad inloggning nollställer den egna adressens räknare, och standardvärdena är 20 fel på 15 minuter", () => {
    const l = new FailureLimiter(2, 60_000);
    l.recordFailure("a", 0);
    l.recordFailure("a", 1);
    expect(l.isBlocked("a", 2)).toBe(true);
    l.reset("a");
    expect(l.isBlocked("a", 3)).toBe(false);
    expect([LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS]).toEqual([20, 15 * 60 * 1000]);
  });

  it("räknar bara på en adress som går att lita på: kräver TRUST_PROXY=true", () => {
    expect(limiterKey("9.9.9.9", {})).toBeNull();
    expect(limiterKey("9.9.9.9", { TRUST_PROXY: "false" })).toBeNull();
    expect(limiterKey(null, { TRUST_PROXY: "true" })).toBeNull();
    expect(limiterKey("9.9.9.9", { TRUST_PROXY: "true" })).toBe("9.9.9.9");
  });
});

describe("krav på tvåfaktor för administratörer", () => {
  it("är av som standard, på med REQUIRE_ADMIN_2FA=true, och aldrig i förhandsvisningsläge", () => {
    expect(isAdminTwoFactorRequired({})).toBe(false);
    expect(isAdminTwoFactorRequired({ REQUIRE_ADMIN_2FA: "true" })).toBe(true);
    expect(isAdminTwoFactorRequired({ REQUIRE_ADMIN_2FA: "yes" })).toBe(false);
    expect(isAdminTwoFactorRequired({ REQUIRE_ADMIN_2FA: "true", DEV_PREVIEW: "1", NODE_ENV: "development", DATABASE_URL: "postgresql://golf:golf@localhost:5433/golf_admin" })).toBe(false);
  });
});
