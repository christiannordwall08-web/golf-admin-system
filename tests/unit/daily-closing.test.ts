import { describe, expect, it } from "vitest";
import {
  MAX_DAY_TOTAL_ORE,
  allowedClosingDates,
  closingStorageKey,
  detectImage,
  isAllowedClosingDate,
  isHeic,
  jpegOrientation,
  parseDayTotal,
  sanitizeJpeg,
} from "@/domain/daily-closing";
import { LocalFileStorage, assertSafeKey } from "@/server/storage/file-storage";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("detectImage – typ avgörs av filens innehåll, inte namn eller angiven typ", () => {
  it("känner igen JPEG, PNG och WebP", () => {
    expect(detectImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]))).toEqual({ mime: "image/jpeg", ext: "jpg" });
    expect(detectImage(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toEqual({ mime: "image/png", ext: "png" });
    const webp = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");
    expect(detectImage(webp)).toEqual({ mime: "image/webp", ext: "webp" });
  });

  it("avvisar allt annat, även filer som utger sig för att vara bilder", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(detectImage(enc("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"))).toBeNull();
    expect(detectImage(enc("<html><script>alert(1)</script></html>"))).toBeNull();
    expect(detectImage(enc("%PDF-1.7"))).toBeNull();
    expect(detectImage(enc("GIF89a"))).toBeNull();
    expect(detectImage(Uint8Array.from([0x4d, 0x5a, 0x90, 0]))).toBeNull(); // körbar fil
    expect(detectImage(new Uint8Array())).toBeNull();
    expect(detectImage(Uint8Array.from([0xff, 0xd8]))).toBeNull(); // för kort
  });
});

describe("parseDayTotal – dagens summa i kronor", () => {
  it("tolkar vanliga skrivsätt till ören", () => {
    expect(parseDayTotal("12345")).toEqual({ ok: true, ore: 1_234_500 });
    expect(parseDayTotal("12 345,50")).toEqual({ ok: true, ore: 1_234_550 });
    expect(parseDayTotal("12 345.5 kr")).toEqual({ ok: true, ore: 1_234_550 });
    expect(parseDayTotal("0")).toEqual({ ok: true, ore: 0 });
  });

  it("avvisar tomt, negativt, text, för många decimaler och orimliga belopp", () => {
    for (const bad of ["", "  ", "-5", "abc", "12,345", "1e5", "12 kr kr"]) expect(parseDayTotal(bad).ok).toBe(false);
    expect(parseDayTotal("10000000").ok).toBe(true);
    expect(parseDayTotal("10000001").ok).toBe(false);
    expect(MAX_DAY_TOTAL_ORE).toBe(1_000_000_000);
  });
});

describe("datum och lagringsnyckel", () => {
  it("godtar idag och tre dagar bakåt, aldrig framåt", () => {
    expect(allowedClosingDates("2026-11-24")).toEqual(["2026-11-24", "2026-11-23", "2026-11-22", "2026-11-21"]);
    expect(isAllowedClosingDate("2026-11-21", "2026-11-24")).toBe(true);
    expect(isAllowedClosingDate("2026-11-20", "2026-11-24")).toBe(false);
    expect(isAllowedClosingDate("2026-11-25", "2026-11-24")).toBe(false);
    expect(allowedClosingDates("2026-03-02")[3]).toBe("2026-02-27");
  });

  it("nyckeln är mappstruktur år/månad/dag och går aldrig att styra med indata", () => {
    const id = "0b7e1c52-6e0f-4d2c-9a38-1f2f4e5a6b7c";
    expect(closingStorageKey("2026-11-24", id, "jpg")).toBe(`dagsavslut/2026/11/24/dagsavslut-${id}.jpg`);
    expect(() => closingStorageKey("2026-11-24", "../../etc/passwd", "jpg")).toThrow();
    expect(() => closingStorageKey("2026/11/24", id, "jpg")).toThrow();
  });
});

describe("LocalFileStorage", () => {
  it("lagrar och läser filer, skriver aldrig över, och släpper aldrig ut sig ur rotmappen", async () => {
    const storage = new LocalFileStorage(mkdtempSync(join(tmpdir(), "golf-storage-")));
    await storage.put("dagsavslut/2026/11/24/a.jpg", Uint8Array.from([1, 2, 3]));
    expect([...(await storage.get("dagsavslut/2026/11/24/a.jpg"))]).toEqual([1, 2, 3]);
    await expect(storage.put("dagsavslut/2026/11/24/a.jpg", Uint8Array.from([9]))).rejects.toThrow(); // finns redan
    await storage.delete("dagsavslut/2026/11/24/a.jpg");
    await expect(storage.get("dagsavslut/2026/11/24/a.jpg")).rejects.toThrow();
    for (const bad of ["../x", "a/../../x", "/etc/passwd", "a//b", "A/B", "", "a/", "a b"]) {
      expect(() => assertSafeKey(bad)).toThrow();
      await expect(storage.put(bad, Uint8Array.from([1]))).rejects.toThrow();
    }
  });
});

// Små JPEG-byggstenar: [FF, markör, längd, innehåll].
const seg = (marker: number, body: number[] | string) => {
  const b = typeof body === "string" ? [...new TextEncoder().encode(body)] : body;
  return [0xff, marker, (b.length + 2) >> 8, (b.length + 2) & 0xff, ...b];
};
/** EXIF (big-endian) med orientering och en "GPS"-text som inte får följa med. */
const exif = (orientation: number) => seg(0xe1, [
  ...new TextEncoder().encode("Exif\0\0"), 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8,
  0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0,
  ...new TextEncoder().encode("GPSDATA!"),
]);
const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const sof = seg(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
const dqt = seg(0xdb, [0, ...Array(64).fill(1)]);
const sos = seg(0xda, [1, 1, 0, 0, 63, 0]);
// Bilddata med en kodad FF (FF 00) och en omstartsmarkör (FF D0): båda hör till datan och ska behållas.
const scan = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");

describe("sanitizeJpeg – metadata tas bort på servern", () => {
  it("tar bort EXIF/GPS, kommentarer och allt efter bildens slut, men behåller bilddatan", () => {
    const trailer = [...SOI, ...seg(0xe1, "Exif\0\0GPSDATA!"), ...EOI]; // en bifogad bild (t.ex. motion photo)
    const input = Uint8Array.from([...SOI, ...seg(0xe0, "JFIF\0\x01\x01"), ...exif(1), ...seg(0xfe, "kommentar"), ...dqt, ...sof, ...sos, ...scan, ...EOI, ...trailer]);
    const out = sanitizeJpeg(input)!;
    expect(out).not.toBeNull();
    expect(text(out)).not.toContain("GPSDATA");
    expect(text(out)).not.toContain("kommentar");
    expect(text(out)).toContain("JFIF");
    expect([...out.slice(-2)]).toEqual(EOI);
    expect(text(out)).toContain(text(Uint8Array.from(scan)));
    expect(detectImage(out)?.mime).toBe("image/jpeg");
  });

  it("progressiva bilder: flera scan-avsnitt och tabeller mellan dem behålls, APP-block mellan dem tas bort", () => {
    const input = Uint8Array.from([...SOI, ...dqt, ...sof, ...sos, ...scan, ...seg(0xe1, "Exif\0\0GPSDATA!"), ...seg(0xc4, [0, 1]), ...sos, 0x99, ...EOI]);
    const out = sanitizeJpeg(input)!;
    expect(text(out)).not.toContain("GPSDATA");
    expect(text(out).split(text(Uint8Array.from(sos))).length).toBe(3); // två SOS
    expect([...out.slice(-3)]).toEqual([0x99, ...EOI]);
  });

  it("behåller bara orienteringen så att bilden fortfarande visas rättvänd", () => {
    const out = sanitizeJpeg(Uint8Array.from([...SOI, ...exif(6), ...dqt, ...sof, ...sos, ...scan, ...EOI]))!;
    expect(jpegOrientation(out)).toBe(6);
    expect(text(out)).not.toContain("GPSDATA");
    expect(jpegOrientation(Uint8Array.from([...SOI, ...exif(8), ...dqt, ...sof, ...sos, ...scan, ...EOI]))).toBe(8);
    const plain = sanitizeJpeg(Uint8Array.from([...SOI, ...exif(1), ...dqt, ...sof, ...sos, ...scan, ...EOI]))!;
    expect(text(plain)).not.toContain("Exif"); // rättvänd: inget EXIF alls
    expect(jpegOrientation(plain)).toBe(1);
  });

  it("trasiga filer avvisas", () => {
    expect(sanitizeJpeg(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 0x10, 0x4a]))).toBeNull(); // avklippt
    expect(sanitizeJpeg(Uint8Array.from([...SOI, ...dqt, ...sof, ...sos, ...scan]))).toBeNull(); // inget slut
    expect(sanitizeJpeg(Uint8Array.from([0x89, 0x50]))).toBeNull();
  });
});

describe("HEIC känns igen för ett begripligt meddelande", () => {
  it("ftyp heic/mif1 är HEIC, JPEG och PNG är det inte", () => {
    const box = (brand: string) => Uint8Array.from([0, 0, 0, 0x18, ...new TextEncoder().encode(`ftyp${brand}`), 0, 0, 0, 0]);
    expect(isHeic(box("heic"))).toBe(true);
    expect(isHeic(box("mif1"))).toBe(true);
    expect(isHeic(box("isom"))).toBe(false); // mp4
    expect(isHeic(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(false);
    expect(detectImage(box("heic"))).toBeNull();
  });
});
