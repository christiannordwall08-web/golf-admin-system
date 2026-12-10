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
    expect(JSON.stringify(audit)).not.toContain("070");
    expect(audit.metadata).toEqual({ changed: ["phone", "emergencyContactName", "emergencyContactPhone"] });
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

  it("metadata (EXIF med GPS, ICC, kommentar) tas bort på servern innan bilden sparas", async () => {
    const ada = await makeEmployee(db, { firstName: "Ada", lastName: "A" });
    // 16×16 JPEG från Pillow med EXIF (kamera "SECRETCAM", GPS), ICC-profil, kommentar och data efter bildens slut.
    const jpeg = new Uint8Array(Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/4QBuRXhpZgAATU0AKgAAAAgAAgEPAAIAAAAKAAAAJoglAAQAAAABAAAAMAAAAABTRUNSRVRDQU0AAAIAAQACAAAAAk4AAAAAAgAFAAAAAwAAAE4AAAAAAAAAOwAAAAEAAAATAAAAAQAAAAAAAAAB/+IAaklDQ19QUk9GSUxFAAEBSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVU//4AD1NFQ1JFVENPTU1FTlT/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDif+Pb/rh/6B/9j/L6dJ6Kg/49v+uH/oH/ANj/AC+nTzv4/wDj/wDSv/tv/Sv8Xxfo38L/AA/l/wAD8vTb/9lUUkFJTEVSU0VDUkVU", "base64"));
    expect(Buffer.from(jpeg).includes("SECRET")).toBe(true);
    await setMyAvatar(db, storage, ada.user!.id, jpeg);
    const stored = await readAvatar(db, storage, ada.user!.id);
    expect(stored?.mime).toBe("image/jpeg");
    const out = Buffer.from(stored!.bytes);
    for (const s of ["SECRET", "Exif", "ICC_PROFILE", "TRAILER"]) expect(out.includes(s)).toBe(false);
    // En fil som ser ut som JPEG men inte går att tolka sparas inte.
    await expect(setMyAvatar(db, storage, ada.user!.id, Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x04, 0x45, 0x78]))).rejects.toThrow(/kunde inte läsas/);
  });
});
