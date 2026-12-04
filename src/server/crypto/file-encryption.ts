import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Kryptering av uppladdade filer (dagsavslut och kvitton) med AES-256-GCM. Nyckeln härleds ur APP_SECRET med ett eget
 * syfte, så den är skild från tvåfaktornyckeln. Format: "GAE1" + iv (12 byte) + tagg (16 byte) + chiffertext.
 * Filer som sparades innan krypteringen fanns (utan "GAE1") läses som de är, så inget gammalt avslut försvinner.
 * Byt aldrig APP_SECRET när det finns krypterade filer: då går de inte att läsa (se docs/DRIFT.md).
 */
const MAGIC = Buffer.from("GAE1", "ascii");
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class MissingFileKeyError extends Error {
  constructor() {
    super("Filkryptering kräver att APP_SECRET är satt (minst 32 slumpade tecken). Be den som driftsätter systemet att sätta den.");
  }
}

const DEV_FALLBACK = "endast-for-utveckling-och-test-byt-i-drift-0123456789";

function fileKey(): Buffer {
  const s = process.env.APP_SECRET;
  let secret: string;
  if (s && s.length >= 32) secret = s;
  else if (process.env.NODE_ENV === "production") throw new MissingFileKeyError(); // aldrig en känd nyckel i drift
  else secret = DEV_FALLBACK;
  return Buffer.from(hkdfSync("sha256", secret, "golf-admin-files", "file-storage-v1", 32));
}

export function isEncryptedFile(bytes: Uint8Array): boolean {
  return bytes.length >= MAGIC.length + IV_BYTES + TAG_BYTES && Buffer.from(bytes.subarray(0, MAGIC.length)).equals(MAGIC);
}

/** Lagringsnyckeln binds in som extra data: en krypterad fil som flyttas till en annan nyckel går inte att läsa. */
export function encryptFile(plain: Uint8Array, storageKey: string): Uint8Array {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", fileKey(), iv);
  cipher.setAAD(Buffer.from(storageKey, "utf8"));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return new Uint8Array(Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ct]));
}

export function decryptFile(stored: Uint8Array, storageKey: string): Uint8Array {
  if (!isEncryptedFile(stored)) return stored; // äldre okrypterad fil
  const buf = Buffer.from(stored);
  const iv = buf.subarray(MAGIC.length, MAGIC.length + IV_BYTES);
  const tag = buf.subarray(MAGIC.length + IV_BYTES, MAGIC.length + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", fileKey(), iv);
  decipher.setAAD(Buffer.from(storageKey, "utf8"));
  decipher.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([decipher.update(buf.subarray(MAGIC.length + IV_BYTES + TAG_BYTES)), decipher.final()]));
}
