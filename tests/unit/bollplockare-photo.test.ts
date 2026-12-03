import { describe, expect, it } from "vitest";
import { MAX_WORK_PHOTO_BYTES, prepareWorkPhoto, sameName, stripJpegMetadata, workPhotoKey } from "@/modules/bollplockare/domain/photo";

const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
/** Minimal JPEG: SOI, JFIF, EXIF med "GPS", kommentar, DQT, SOF0, DHT, SOS med bilddata, EOI. */
const jpeg = (extra: number[][] = []) =>
  Uint8Array.from([
    0xff, 0xd8,
    ...seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0]),
    ...seg(0xe1, [...Buffer.from("Exif\0\0GPSLatitude=59.4")]),
    ...seg(0xfe, [...Buffer.from("hemlig kommentar")]),
    ...extra.flat(),
    ...seg(0xdb, [0, 1, 2, 3]),
    ...seg(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
    ...seg(0xc4, [0, 1, 2]),
    ...seg(0xda, [1, 1, 0, 0, 0x3f, 0]),
    0x12, 0x34, 0xff, 0x00, 0x56,
    0xff, 0xd9,
  ]);
const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");

describe("foto vid utcheckning", () => {
  it("tar bort platsinformation och kommentarer men behåller bilden", () => {
    const clean = stripJpegMetadata(jpeg())!;
    expect(clean).not.toBeNull();
    expect(text(clean)).not.toContain("GPSLatitude");
    expect(text(clean)).not.toContain("Exif");
    expect(text(clean)).not.toContain("hemlig");
    expect(text(clean)).toContain("JFIF");
    expect(Array.from(clean.slice(0, 2))).toEqual([0xff, 0xd8]);
    expect(Array.from(clean.slice(-2))).toEqual([0xff, 0xd9]);
    expect(Array.from(clean)).toContain(0x12); // bilddata finns kvar
    expect(clean.length).toBeLessThan(jpeg().length);
  });

  it("tar bort även andra programspecifika segment och XMP", () => {
    const clean = stripJpegMetadata(jpeg([seg(0xe1, [...Buffer.from("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>")]), seg(0xed, [...Buffer.from("Photoshop 3.0")])]))!;
    expect(text(clean)).not.toContain("xmpmeta");
    expect(text(clean)).not.toContain("Photoshop");
  });

  it("avvisar allt som inte är en hel JPEG", () => {
    expect(stripJpegMetadata(Uint8Array.from([1, 2, 3, 4]))).toBeNull();
    expect(stripJpegMetadata(jpeg().slice(0, 30))).toBeNull(); // avklippt
    const noEoi = jpeg().slice(0, -2);
    expect(stripJpegMetadata(noEoi)).toBeNull();
  });

  it("godtar bara JPEG och begränsar storleken", () => {
    expect(prepareWorkPhoto(jpeg())).toMatchObject({ ok: true });
    expect(prepareWorkPhoto(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))).toMatchObject({ ok: false, problem: "NOT_JPEG" });
    expect(prepareWorkPhoto(new Uint8Array(MAX_WORK_PHOTO_BYTES + 1))).toMatchObject({ ok: false, problem: "TOO_LARGE" });
    expect(prepareWorkPhoto(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4]))).toMatchObject({ ok: false, problem: "BROKEN" });
  });

  it("lagringsnyckeln är säker", () => {
    expect(workPhotoKey("2026-12-02", "cmabcdefgh12", "0a1b2c3d4e5f")).toBe("bollplockare/foto/2026/12/cmabcdefgh12-0a1b2c3d4e5f.jpg");
    expect(() => workPhotoKey("2026-12-02", "../../etc", "0a1b2c3d")).toThrow();
    expect(() => workPhotoKey("12/02", "cmabcdefgh12", "0a1b2c3d")).toThrow();
  });

  it("namnet jämförs utan hänsyn till versaler och mellanslag", () => {
    expect(sameName("  anna   SVENSSON ", "Anna Svensson")).toBe(true);
    expect(sameName("Åsa Öberg", "åsa öberg")).toBe(true);
    expect(sameName("Anna", "Anna Svensson")).toBe(false);
    expect(sameName("", "")).toBe(false);
  });
});
