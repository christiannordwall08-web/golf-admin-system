import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { weekPeriod } from "@/domain/report-period";
import { decryptFile, encryptFile } from "@/server/crypto/file-encryption";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { buildClosingPdf, buildPeriodPdf, buildPeriodWorkbook, getClosingsForPeriod, logClosingExport } from "@/server/services/closing-export";
import { getClosingsMonth, submitDailyClosing } from "@/server/services/daily-closing";
import { EncryptedFileStorage, LocalFileStorage } from "@/server/storage/file-storage";
import { makeAdmin, makeEmployee, makeShift, resetDb, testDb } from "./helpers";

const db = testDb();
const NOW = new Date("2026-11-26T19:00:00Z"); // torsdag kväll, vecka 48 (23–29 nov)
// 1×1 PNG (riktig bild som kan bäddas in i PDF).
const png = (n: number) => {
  const b = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  return new Uint8Array(Buffer.concat([b, Buffer.from([n])])); // en extra byte efter IEND: annan kontrollsumma, samma bild
};

let storage: EncryptedFileStorage;
beforeEach(async () => {
  await resetDb(db);
  storage = new EncryptedFileStorage(new LocalFileStorage(mkdtempSync(join(tmpdir(), "golf-export-"))), { encrypt: encryptFile, decrypt: decryptFile });
});

async function week() {
  const adminUser = await makeAdmin(db, "Adam");
  const admin = { id: adminUser.id, role: "ADMIN" as const };
  const ada = await makeEmployee(db, { firstName: "Ada", lastName: "Andersson" });
  const bo = await makeEmployee(db, { firstName: "Bo", lastName: "Berg" });
  for (const date of ["2026-11-23", "2026-11-24", "2026-11-25"]) {
    await makeShift(db, { employeeId: ada.employee.id, createdById: adminUser.id, date, from: "10:00", to: "18:00", publicationStatus: "PUBLISHED" });
  }
  const as = (e: typeof ada) => ({ id: e.user!.id, role: "GOLFSHOP" as const });
  // Måndag: ett avslut. Tisdag: skickat två gånger (det senare gäller). Onsdag: saknas.
  await submitDailyClosing(db, storage, as(ada), { workDate: "2026-11-23", dayTotalOre: 1_000_00, bytes: png(1), sharpnessScore: 400, now: new Date("2026-11-23T18:00:00Z") });
  await submitDailyClosing(db, storage, as(ada), { workDate: "2026-11-24", dayTotalOre: 2_000_00, bytes: png(2), sharpnessScore: 12, now: new Date("2026-11-24T18:00:00Z") });
  await submitDailyClosing(db, storage, as(bo), { workDate: "2026-11-24", dayTotalOre: 2_500_00, bytes: png(3), note: "Rättad summa", sharpnessScore: 12, now: new Date("2026-11-24T18:30:00Z") });
  return { admin, ada, bo, as };
}

describe("dagsavslut till redovisningen", () => {
  it("veckans underlag: senaste avslutet per dag gäller, saknade och suddiga dagar märks", async () => {
    const w = await week();
    const data = await getClosingsForPeriod(db, w.admin, weekPeriod("2026-11-26"), NOW);
    expect(data.totalOre).toBe(1_000_00 + 2_500_00);
    expect(data.missingDates).toEqual(["2026-11-25"]);
    expect(data.closings.filter((c) => c.superseded).map((c) => c.employeeName)).toEqual(["Ada Andersson"]);
    expect(data.blurryCount).toBe(1); // bara det gällande avslutet räknas
    expect(data.unreviewedCount).toBe(2);
    expect(data.days.find((d) => d.date === "2026-11-24")).toMatchObject({ totalOre: 2_500_00, closings: 2, missing: false });
  });

  it("skärpan sparas och syns i månadsvyn", async () => {
    const w = await week();
    const m = await getClosingsMonth(db, w.admin, { year: 2026, month: 11, now: NOW });
    expect(m.days.find((d) => d.date === "2026-11-24")?.closings[0]).toMatchObject({ employeeName: "Bo Berg", blurry: true });
    expect(m.days.find((d) => d.date === "2026-11-23")?.closings[0].blurry).toBe(false);
  });

  it("bygger PDF med alla bilder och Excel, och loggar hämtningen", async () => {
    const w = await week();
    const data = await getClosingsForPeriod(db, w.admin, weekPeriod("2026-11-26"), NOW);
    const pdf = await buildPeriodPdf(data, storage, NOW);
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(2000);
    const xlsx = buildPeriodWorkbook(data);
    expect(Buffer.from(xlsx.subarray(0, 2)).toString()).toBe("PK");
    await logClosingExport(db, w.admin, data.period, "PDF", data.closings.length);
    expect((await db.auditLog.findFirstOrThrow({ where: { action: "DAILY_CLOSING_EXPORTED" } })).metadata).toEqual({ format: "PDF", from: "2026-11-23", to: "2026-11-29", closings: 3 });
  });

  it("PDF för ett avslut: Admin och den som skickade in, ingen annan", async () => {
    const w = await week();
    const c = await db.dailyClosing.findFirstOrThrow({ where: { note: "Rättad summa" } });
    expect((await buildClosingPdf(db, storage, w.admin, c.id, NOW)).filename).toBe("dagsavslut-2026-11-24.pdf");
    expect((await buildClosingPdf(db, storage, w.as(w.bo), c.id, NOW)).pdf.length).toBeGreaterThan(1000);
    await expect(buildClosingPdf(db, storage, w.as(w.ada), c.id, NOW)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("bara administratörer får hämta periodens underlag", async () => {
    const w = await week();
    await expect(getClosingsForPeriod(db, w.as(w.ada), weekPeriod("2026-11-26"), NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("en vriden JPEG (EXIF-orientering 6) och en kommentar med styrtecken: PDF:en byggs ändå", async () => {
    const w = await week();
    const base = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAABAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDAooorgPrT/9k=", "base64");
    const exif6 = [0xff, 0xe1, 0x00, 0x22, ...Buffer.from("Exif\0\0"), 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    const rotated = new Uint8Array([...base.subarray(0, 2), ...exif6, ...base.subarray(2)]);
    await submitDailyClosing(db, storage, w.as(w.ada), { workDate: "2026-11-26", dayTotalOre: 3_000_00, bytes: rotated, now: NOW });
    const data = await getClosingsForPeriod(db, w.admin, weekPeriod("2026-11-26"), NOW);
    const pdf = await buildPeriodPdf(data, storage, NOW);
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe("%PDF-");
    // Kommentar med styrtecken och ett mycket långt ord får inte krascha PDF:en.
    await submitDailyClosing(db, storage, w.as(w.bo), { workDate: "2026-11-26", dayTotalOre: 3_100_00, bytes: png(9), note: `a\u0081b ${"1".repeat(300)}`, now: new Date(NOW.getTime() + 60_000) });
    const again = await buildPeriodPdf(await getClosingsForPeriod(db, w.admin, weekPeriod("2026-11-26"), NOW), storage, NOW);
    expect(again.length).toBeGreaterThan(2000);
  });
});
