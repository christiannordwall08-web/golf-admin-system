import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { decryptFile, encryptFile, isEncryptedFile } from "@/server/crypto/file-encryption";
import { ValidationError } from "@/server/errors";
import { getEmployeeProfile } from "@/server/queries/profile";
import { getMyProfile, readAvatar, removeMyAvatar, setMyAvatar, updateMyContact } from "@/server/services/profile";
import { EncryptedFileStorage, LocalFileStorage } from "@/server/storage/file-storage";
import { makeAdmin, makeEmployee, resetDb, testDb } from "./helpers";

const db = testDb();
const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
let dir: string;
let storage: EncryptedFileStorage;

beforeEach(async () => {
  await resetDb(db);
  dir = mkdtempSync(join(tmpdir(), "golf-avatar-"));
  storage = new EncryptedFileStorage(new LocalFileStorage(dir), { encrypt: encryptFile, decrypt: decryptFile });
});

describe("egen profil", () => {
  it("kontaktuppgifter och anhörig sparas på alla anställningar, loggas utan värden och syns för Admin", async () => {
    const adminUser = await makeAdmin(db, "Adam");
    const ada = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    await updateMyContact(db, ada.user!.id, { phone: "070-123 45 67", emergencyContactName: "Mamma Anna", emergencyContactPhone: "070-765 43 21" });
    expect(await getMyProfile(db, ada.user!.id)).toMatchObject({ hasEmployee: true, phone: "070-123 45 67", emergencyContactName: "Mamma Anna", avatarUrl: null });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "OWN_CONTACT_UPDATED" } });
    // Kontrollera specifika fält (inte substring i hela JSON: slumpade id:n kan av en slump innehålla "070").
    expect(audit.metadata).toEqual({ changed: ["phone", "emergencyContactName", "emergencyContactPhone"] });
    const values = [audit.action, audit.entityType, audit.metadata].map((v) => JSON.stringify(v));
    for (const forbidden of ["070-123 45 67", "070-765 43 21", "Mamma Anna", "0701234567", "0707654321"]) {
      expect(values.join("|")).not.toContain(forbidden);
    }
    const p = await getEmployeeProfile(db, { id: adminUser.id, role: "ADMIN" }, ada.employee.id, { year: 2026, month: 12 });
    expect(p.emergencyContact).toEqual({ name: "Mamma Anna", phone: "070-765 43 21" });
    await expect(updateMyContact(db, ada.user!.id, { phone: "<b>", emergencyContactName: "", emergencyContactPhone: "" })).rejects.toBeInstanceOf(ValidationError);
    await expect(updateMyContact(db, ada.user!.id, { phone: "", emergencyContactName: "Bara namn", emergencyContactPhone: "" })).rejects.toThrow(/både namn och telefon/);
    await expect(updateMyContact(db, adminUser.id, { phone: "1", emergencyContactName: "", emergencyContactPhone: "" })).rejects.toThrow(/bara för personal/);
  });

  it("profilbilden sparas krypterad, byts och tas bort utan att lämna gamla filer", async () => {
    const ada = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    const k1 = await setMyAvatar(db, storage, ada.user!.id, png);
    expect(isEncryptedFile(readFileSync(join(dir, k1)))).toBe(true);
    const k2 = await setMyAvatar(db, storage, ada.user!.id, png);
    expect(readdirSync(join(dir, "avatars", ada.user!.id))).toEqual([k2.split("/").at(-1)]);
    expect((await readAvatar(db, storage, ada.user!.id))?.mime).toBe("image/png");
    expect((await getMyProfile(db, ada.user!.id)).avatarUrl).toMatch(new RegExp(`^/api/avatar/${ada.user!.id}\\?v=\\d+$`));
    await expect(setMyAvatar(db, storage, ada.user!.id, Uint8Array.from([1, 2, 3]))).rejects.toThrow(/JPEG, PNG eller WebP/);
    await removeMyAvatar(db, storage, ada.user!.id);
    expect(readdirSync(join(dir, "avatars", ada.user!.id))).toEqual([]);
    expect(await readAvatar(db, storage, ada.user!.id)).toBeNull();
  });
});
