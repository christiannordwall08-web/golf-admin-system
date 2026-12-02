import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MissingFileKeyError, decryptFile, encryptFile, isEncryptedFile } from "@/server/crypto/file-encryption";
import { EncryptedFileStorage, LocalFileStorage } from "@/server/storage/file-storage";
import { pdfSafe, wrapText } from "@/server/pdf/text";

const KEY = "dagsavslut/2026/12/02/dagsavslut-aaaaaaaa.jpg";
const plain = Uint8Array.from([0xff, 0xd8, 0xff, 1, 2, 3, 4, 5]);

afterEach(() => vi.unstubAllEnvs());

describe("filkryptering", () => {
  it("krypterar och dekrypterar, och samma fil blir olika chiffertext varje gång", () => {
    const a = encryptFile(plain, KEY);
    const b = encryptFile(plain, KEY);
    expect(isEncryptedFile(a)).toBe(true);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect([...decryptFile(a, KEY)]).toEqual([...plain]);
  });

  it("en ändrad byte eller fel lagringsnyckel avslöjas", () => {
    const a = encryptFile(plain, KEY);
    a[a.length - 1] ^= 1;
    expect(() => decryptFile(a, KEY)).toThrow();
    expect(() => decryptFile(encryptFile(plain, KEY), "annan/nyckel.jpg")).toThrow();
  });

  it("äldre okrypterade filer läses som de är", () => {
    expect(isEncryptedFile(plain)).toBe(false);
    expect(decryptFile(plain, KEY)).toBe(plain);
  });

  it("i drift utan APP_SECRET vägras kryptering (ingen känd nyckel)", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_SECRET", "");
    expect(() => encryptFile(plain, KEY)).toThrow(MissingFileKeyError);
  });

  it("lagringen sparar bara chiffertext på disken och läser både nya och gamla filer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "golf-enc-"));
    const storage = new EncryptedFileStorage(new LocalFileStorage(dir), { encrypt: encryptFile, decrypt: decryptFile });
    await storage.put(KEY, plain);
    const onDisk = readFileSync(join(dir, KEY));
    expect(isEncryptedFile(onDisk)).toBe(true);
    expect(onDisk.includes(Buffer.from([1, 2, 3, 4, 5]))).toBe(false);
    expect([...(await storage.get(KEY))]).toEqual([...plain]);
    const old = "dagsavslut/2025/01/01/dagsavslut-bbbbbbbb.jpg";
    mkdirSync(join(dir, "dagsavslut/2025/01/01"), { recursive: true });
    writeFileSync(join(dir, old), plain);
    expect([...(await storage.get(old))]).toEqual([...plain]);
    await storage.delete(KEY);
    expect(readdirSync(join(dir, "dagsavslut/2026/12/02"))).toHaveLength(0);
  });
});

describe("text i PDF", () => {
  it("ersätter tecken som typsnittet inte klarar men behåller svenska bokstäver", () => {
    expect(pdfSafe("Åsa Ödman – 1 234 kr − 5 😀\nrad")).toBe("Åsa Ödman – 1 234 kr - 5 ? rad");
  });
  it("radbryter efter bredd", () => {
    expect(wrapText("ett två tre fyra", 7, (s) => s.length)).toEqual(["ett två", "tre", "fyra"]);
  });
});
