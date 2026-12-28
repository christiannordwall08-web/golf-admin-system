import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { decryptFile, encryptFile } from "@/server/crypto/file-encryption";

/**
 * Filförvaring bakom ett litet gränssnitt, så att lokal disk kan bytas mot en molntjänst (S3 m.fl.) utan att resten
 * av appen ändras. Nycklar är relativa sökvägar byggda av appen, aldrig av användarens indata.
 * Filer läggs ALDRIG under /public: de når användare bara via en inloggad route som kontrollerar behörighet.
 */
export interface FileStorage {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  delete(key: string): Promise<void>;
}

const KEY = /^[a-z0-9][a-z0-9._/-]{0,250}$/;

export function assertSafeKey(key: string): void {
  if (!KEY.test(key) || key.includes("..") || key.includes("//") || key.endsWith("/")) {
    throw new RangeError("Ogiltig lagringsnyckel.");
  }
}

/** Lokal disk (utveckling och enkla driftsättningar). Rotmappen ignoreras av git och ligger utanför `public/`. */
export class LocalFileStorage implements FileStorage {
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  private pathFor(key: string): string {
    assertSafeKey(key);
    const full = resolve(this.root, key);
    if (!full.startsWith(this.root + sep)) throw new RangeError("Ogiltig lagringsnyckel.");
    return full;
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const full = this.pathFor(key);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, bytes, { flag: "wx", mode: 0o600 }); // wx: skriv aldrig över en befintlig fil
  }

  async get(key: string): Promise<Uint8Array> {
    return readFile(this.pathFor(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }
}

/**
 * Krypterar allt som sparas (AES-256-GCM, se src/server/crypto/file-encryption.ts) och dekrypterar vid läsning.
 * Den som kommer åt disken eller en backup ser bara chiffertext. Äldre okrypterade filer läses som de är.
 */
export class EncryptedFileStorage implements FileStorage {
  constructor(
    private readonly inner: FileStorage,
    private readonly crypto: { encrypt(b: Uint8Array, key: string): Uint8Array; decrypt(b: Uint8Array, key: string): Uint8Array },
  ) {}

  async put(key: string, bytes: Uint8Array): Promise<void> {
    await this.inner.put(key, this.crypto.encrypt(bytes, key));
  }

  async get(key: string): Promise<Uint8Array> {
    return this.crypto.decrypt(await this.inner.get(key), key);
  }

  async delete(key: string): Promise<void> {
    await this.inner.delete(key);
  }
}

/** Minsta del av databasklienten som behövs, så att förvaringen kan testas och inte drar in hela appen. */
export interface StoredFileTable {
  storedFile: {
    create(args: { data: { key: string; bytes: Uint8Array<ArrayBuffer> } }): Promise<unknown>;
    findUnique(args: { where: { key: string }; select: { bytes: true } }): Promise<{ bytes: Uint8Array } | null>;
    deleteMany(args: { where: { key: string } }): Promise<unknown>;
  };
}

/**
 * Filer i databastabellen `StoredFile`, för drift utan egen disk (t.ex. Vercel). Används med `STORAGE_DRIVER=database`.
 * Precis som på disk skrivs en befintlig nyckel aldrig över (primärnyckeln stoppar det).
 */
export class DatabaseFileStorage implements FileStorage {
  constructor(private readonly db: () => Promise<StoredFileTable>) {}

  async put(key: string, bytes: Uint8Array): Promise<void> {
    assertSafeKey(key);
    await (await this.db()).storedFile.create({ data: { key, bytes: new Uint8Array(bytes) } });
  }

  async get(key: string): Promise<Uint8Array> {
    assertSafeKey(key);
    const row = await (await this.db()).storedFile.findUnique({ where: { key }, select: { bytes: true } });
    if (!row) throw Object.assign(new Error("Filen finns inte."), { code: "ENOENT" });
    return new Uint8Array(row.bytes);
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    await (await this.db()).storedFile.deleteMany({ where: { key } });
  }
}

let shared: FileStorage | undefined;
/**
 * Appens förvaring, alltid krypterad. Standard: disk i STORAGE_DIR (`.storage` i projektet).
 * Med `STORAGE_DRIVER=database` sparas filerna i databasen i stället (för drift utan disk, t.ex. Vercel).
 */
export function getStorage(): FileStorage {
  if (!shared) {
    const inner: FileStorage =
      process.env.STORAGE_DRIVER === "database"
        ? // Databasklienten laddas först när en fil faktiskt läses eller sparas, så disk-läget aldrig rör den.
          new DatabaseFileStorage(async () => (await import("@/server/db")).getDb())
        : new LocalFileStorage(process.env.STORAGE_DIR ?? ".storage");
    shared = new EncryptedFileStorage(inner, { encrypt: encryptFile, decrypt: decryptFile });
  }
  return shared;
}
