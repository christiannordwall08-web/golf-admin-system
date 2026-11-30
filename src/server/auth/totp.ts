import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/**
 * Tvåfaktorsinloggning med engångskoder (TOTP, RFC 6238) för autentiseringsappar (Google Authenticator, Microsoft Authenticator,
 * 1Password, Aegis m.fl.). Inga externa beroenden: bara Node:s `crypto`.
 *
 *  - SHA-1, 6 siffror, 30 sekunder (standardvärdena som alla appar stöder). Fönster ±1 steg mot klockavvikelse.
 *  - Hemligheten lagras KRYPTERAD (AES-256-GCM, nyckel härledd ur APP_SECRET) och visas aldrig igen efter aktivering.
 *  - En kod kan bara användas en gång (senast använda steg sparas).
 *  - Återställningskoder: 10 st, slumpade, sparas bara som SHA-256-hashar, varje kod gäller en gång.
 */

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_ISSUER = "Golf Admin";
export const RECOVERY_CODE_COUNT = 10;

// ---------------------------------------------------------------------------------------------------------------------
// Base32 (RFC 4648), utan utfyllnad
// ---------------------------------------------------------------------------------------------------------------------

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error("Ogiltig base32-sträng.");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

// ---------------------------------------------------------------------------------------------------------------------
// Koder
// ---------------------------------------------------------------------------------------------------------------------

/** Ny slumpad hemlighet (160 bitar), base32. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** Koden för ett visst 30-sekundersteg. */
export function totpCode(secretBase32: string, step: number, digits = TOTP_DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", Buffer.from(base32Decode(secretBase32))).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const stepOf = (now: Date): number => Math.floor(now.getTime() / 1000 / TOTP_PERIOD_SECONDS);

const sameString = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Kontrollerar en kod. Returnerar det steg koden gäller (för att hindra återanvändning) eller null.
 * `lastStep`: koder för det steget eller tidigare godtas inte.
 */
export function verifyTotp(secretBase32: string, input: string, now: Date, lastStep: number | null = null, window = 1): number | null {
  const code = input.replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return null;
  const current = stepOf(now);
  let found: number | null = null;
  // Går igenom alla steg i fönstret utan att avbryta tidigt (jämn svarstid).
  for (let s = current - window; s <= current + window; s++) {
    if (sameString(totpCode(secretBase32, s), code) && found === null && (lastStep === null || s > lastStep)) found = s;
  }
  return found;
}

/** otpauth-adress som autentiseringsappar förstår (för QR-kod eller manuell inmatning). */
export function otpauthUri(accountEmail: string, secretBase32: string): string {
  const label = encodeURIComponent(`${TOTP_ISSUER}:${accountEmail}`);
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${encodeURIComponent(TOTP_ISSUER)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

/** Hemligheten grupperad i fyra tecken för att vara lätt att skriva av. */
export const groupSecret = (secret: string) => secret.replace(/(.{4})/g, "$1 ").trim();

// ---------------------------------------------------------------------------------------------------------------------
// Återställningskoder
// ---------------------------------------------------------------------------------------------------------------------

/** Utan 0/O/1/I/L så att de är lätta att skriva av. */
const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const one = () => Array.from({ length: 10 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join("").replace(/(.{5})(.{5})/, "$1-$2");
  return Array.from({ length: count }, one);
}

/** Normaliserar det användaren skriver (gemener, mellanslag, med eller utan bindestreck). */
export function normalizeRecoveryCode(input: string): string {
  const raw = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return raw.length === 10 ? `${raw.slice(0, 5)}-${raw.slice(5)}` : raw;
}

export const hashRecoveryCode = (code: string): string => createHash("sha256").update(normalizeRecoveryCode(code)).digest("hex");

// ---------------------------------------------------------------------------------------------------------------------
// Nyckelhantering: hemligheter krypteras och utmaningar signeras med nycklar härledda ur APP_SECRET
// ---------------------------------------------------------------------------------------------------------------------

export class MissingAppSecretError extends Error {
  constructor() {
    super("Tvåfaktor kräver att APP_SECRET är satt (minst 32 slumpade tecken). Be den som driftsätter systemet att sätta den.");
  }
}

const DEV_FALLBACK = "endast-for-utveckling-och-test-byt-i-drift-0123456789";

function appSecret(): string {
  const s = process.env.APP_SECRET;
  if (s && s.length >= 32) return s;
  // I drift får en saknad hemlighet aldrig tyst ersättas av en känd: då vägrar vi.
  if (process.env.NODE_ENV === "production") throw new MissingAppSecretError();
  return DEV_FALLBACK;
}

const derive = (purpose: string): Buffer => Buffer.from(hkdfSync("sha256", appSecret(), "golf-admin-2fa", purpose, 32));

/** AES-256-GCM. Format: v1.<iv>.<tag>.<chiffertext> (base64url). */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive("totp-secret"), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(stored: string): string {
  const [v, iv, tag, ct] = stored.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Okänt format på sparad hemlighet.");
  const decipher = createDecipheriv("aes-256-gcm", derive("totp-secret"), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

// ---------------------------------------------------------------------------------------------------------------------
// Utmaning mellan lösenordssteget och kodsteget (signerad, kortlivad)
// ---------------------------------------------------------------------------------------------------------------------

export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export type Challenge = { userId: string; audience: "ADMIN" | "EMPLOYEE" };

/** Bevisar att lösenordet nyss stämde. Går ut efter 5 minuter och går inte att ändra (HMAC). Innehåller ingen hemlighet. */
export function signChallenge(c: Challenge, now: Date): string {
  const payload = Buffer.from(JSON.stringify({ u: c.userId, a: c.audience, e: now.getTime() + CHALLENGE_TTL_MS })).toString("base64url");
  const mac = createHmac("sha256", derive("login-challenge")).update(payload).digest("base64url");
  return `${payload}.${mac}`;
}

export function verifyChallenge(token: string, now: Date): Challenge | null {
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return null;
  const expected = createHmac("sha256", derive("login-challenge")).update(payload).digest("base64url");
  if (!sameString(mac, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; a?: unknown; e?: unknown };
    if (typeof p.u !== "string" || (p.a !== "ADMIN" && p.a !== "EMPLOYEE") || typeof p.e !== "number" || p.e < now.getTime()) return null;
    return { userId: p.u, audience: p.a };
  } catch {
    return null;
  }
}
