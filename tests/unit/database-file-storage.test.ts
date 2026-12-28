import { describe, expect, it } from "vitest";
import { DatabaseFileStorage, type StoredFileTable } from "@/server/storage/file-storage";

/** En minnesbaserad tabell som beter sig som StoredFile (primärnyckel på key). */
function fakeTable(): StoredFileTable & { rows: Map<string, Uint8Array> } {
  const rows = new Map<string, Uint8Array>();
  return {
    rows,
    storedFile: {
      async create({ data }) {
        if (rows.has(data.key)) throw new Error("Unique constraint failed on the fields: (`key`)");
        rows.set(data.key, new Uint8Array(data.bytes));
        return data;
      },
      async findUnique({ where }) {
        const bytes = rows.get(where.key);
        return bytes ? { bytes } : null;
      },
      async deleteMany({ where }) {
        rows.delete(where.key);
        return { count: 1 };
      },
    },
  };
}

describe("DatabaseFileStorage", () => {
  it("sparar, läser och raderar en fil", async () => {
    const table = fakeTable();
    const storage = new DatabaseFileStorage(async () => table);
    await storage.put("closings/a/1.jpg", new Uint8Array([1, 2, 3]));
    expect(Array.from(await storage.get("closings/a/1.jpg"))).toEqual([1, 2, 3]);
    await storage.delete("closings/a/1.jpg");
    await expect(storage.get("closings/a/1.jpg")).rejects.toThrow("Filen finns inte.");
  });

  it("skriver aldrig över en befintlig fil", async () => {
    const table = fakeTable();
    const storage = new DatabaseFileStorage(async () => table);
    await storage.put("x/1.jpg", new Uint8Array([1]));
    await expect(storage.put("x/1.jpg", new Uint8Array([2]))).rejects.toThrow();
    expect(Array.from(table.rows.get("x/1.jpg") ?? [])).toEqual([1]);
  });

  it("nekar osäkra nycklar", async () => {
    const storage = new DatabaseFileStorage(async () => fakeTable());
    await expect(storage.put("../hemligt", new Uint8Array([1]))).rejects.toThrow("Ogiltig lagringsnyckel.");
    await expect(storage.get("/etc/passwd")).rejects.toThrow("Ogiltig lagringsnyckel.");
  });

  it("radering av en fil som inte finns ger inget fel", async () => {
    const storage = new DatabaseFileStorage(async () => fakeTable());
    await expect(storage.delete("saknas/1.jpg")).resolves.toBeUndefined();
  });
});
