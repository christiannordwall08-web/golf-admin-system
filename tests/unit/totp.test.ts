import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  normalizeRecoveryCode,
  otpauthUri,
  signChallenge,
  stepOf,
  totpCode,
  verifyChallenge,
  verifyTotp,
} from "@/server/auth/totp";

// RFC 6238, bilaga B: hemlighet "12345678901234567890" (ASCII), SHA-1. Åttasiffriga värden i RFC:n, de sex sista siffrorna här.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP enligt RFC 6238", () => {
  it("ger RFC:ns testvärden", () => {
    const vectors: [number, string][] = [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]];
    for (const [seconds, code] of vectors) expect(totpCode(RFC_SECRET, stepOf(new Date(seconds * 1000)))).toBe(code);
  });

  it("base32 går fram och tillbaka, och ogiltiga tecken avvisas", () => {
    const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(Array.from(base32Decode(base32Encode(bytes)))).toEqual(Array.from(bytes));
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(() => base32Decode("1!?")).toThrow();
    expect(generateTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });

  it("godtar föregående, aktuellt och nästa steg, men inte fler (klockavvikelse)", () => {
    const now = new Date(1_700_000_000_000);
    const s = stepOf(now);
    for (const d of [-1, 0, 1]) expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, s + d), now)).toBe(s + d);
    for (const d of [-2, 2, 5]) expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, s + d), now)).toBeNull();
  });

  it("samma kod kan inte användas två gånger (senast använda steg)", () => {
    const now = new Date(1_700_000_000_000);
    const code = totpCode(RFC_SECRET, stepOf(now));
    const step = verifyTotp(RFC_SECRET, code, now, null);
    expect(step).toBe(stepOf(now));
    expect(verifyTotp(RFC_SECRET, code, now, step)).toBeNull();
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, stepOf(now) + 1), now, step)).toBe(stepOf(now) + 1);
  });

  it("felaktiga former avvisas, men mellanslag i koden är ok", () => {
    const now = new Date(1_700_000_000_000);
    const code = totpCode(RFC_SECRET, stepOf(now));
    expect(verifyTotp(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, now)).toBe(stepOf(now));
    for (const bad of ["", "12345", "1234567", "abcdef", "12 34 5x"]) expect(verifyTotp(RFC_SECRET, bad, now)).toBeNull();
  });

  it("otpauth-adressen innehåller hemlighet, utfärdare och e-post", () => {
    const uri = otpauthUri("adam@example.test", "ABCDEFGH");
    expect(uri).toContain("otpauth://totp/Golf%20Admin%3Aadam%40example.test");
    expect(uri).toContain("secret=ABCDEFGH");
    expect(uri).toContain("digits=6");
  });
});

describe("återställningskoder", () => {
  it("10 unika koder i formatet XXXXX-XXXXX utan förväxlingsbara tecken, och tolerant inmatning", () => {
    const codes = generateRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
    const c = codes[0];
    expect(normalizeRecoveryCode(c.toLowerCase().replace("-", " "))).toBe(c);
    expect(hashRecoveryCode(c)).toBe(hashRecoveryCode(c.replace("-", "").toLowerCase()));
    expect(hashRecoveryCode(c)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRecoveryCode(c)).not.toBe(hashRecoveryCode(codes[1]));
  });
});

describe("kryptering och utmaning", () => {
  it("hemligheten krypteras så att den inte syns i klartext, går att läsa tillbaka och upptäcker ändring", () => {
    const secret = generateTotpSecret();
    const enc = encryptSecret(secret);
    expect(enc.startsWith("v1.")).toBe(true);
    expect(enc).not.toContain(secret);
    expect(decryptSecret(enc)).toBe(secret);
    expect(encryptSecret(secret)).not.toBe(enc); // ny slumpad iv varje gång
    const [v, iv, tag, ct] = enc.split(".");
    expect(() => decryptSecret([v, iv, tag, `${ct.slice(0, -2)}AA`].join("."))).toThrow();
    expect(() => decryptSecret("skräp")).toThrow();
  });

  it("utmaningen gäller i 5 minuter, kan inte ändras och kan inte förfalskas", () => {
    const now = new Date("2026-11-26T10:00:00Z");
    const token = signChallenge({ userId: "u1", audience: "ADMIN" }, now);
    expect(verifyChallenge(token, new Date(now.getTime() + 4 * 60_000))).toEqual({ userId: "u1", audience: "ADMIN" });
    expect(verifyChallenge(token, new Date(now.getTime() + 6 * 60_000))).toBeNull();
    const [payload, mac] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ u: "u2", a: "ADMIN", e: now.getTime() + 999_999_999 })).toString("base64url");
    expect(verifyChallenge(`${forged}.${mac}`, now)).toBeNull();
    expect(verifyChallenge(`${payload}.x`, now)).toBeNull();
    expect(verifyChallenge("skräp", now)).toBeNull();
  });
});
