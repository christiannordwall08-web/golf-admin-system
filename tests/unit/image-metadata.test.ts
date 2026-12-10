import { describe, expect, it } from "vitest";
import { stripImageMetadata, stripJpeg, stripPng, stripWebp } from "@/domain/image-metadata";

/**
 * Riktiga små bilder (16×16) skapade med Pillow, med EXIF (kameramodell "SECRETCAM" och GPS-position), ICC-profil, kommentar,
 * textfält och, för JPEG, data efter bildens slut ("TRAILERSECRET").
 */
const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const JPEG = b64("/9j/4AAQSkZJRgABAQAAAQABAAD/4QBuRXhpZgAATU0AKgAAAAgAAgEPAAIAAAAKAAAAJoglAAQAAAABAAAAMAAAAABTRUNSRVRDQU0AAAIAAQACAAAAAk4AAAAAAgAFAAAAAwAAAE4AAAAAAAAAOwAAAAEAAAATAAAAAQAAAAAAAAAB/+IAaklDQ19QUk9GSUxFAAEBSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVUSUNDU0VDUkVU//4AD1NFQ1JFVENPTU1FTlT/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDif+Pb/rh/6B/9j/L6dJ6Kg/49v+uH/oH/ANj/AC+nTzv4/wDj/wDSv/tv/Sv8Xxfo38L/AA/l/wAD8vTb/9lUUkFJTEVSU0VDUkVU");
const PROGRESSIVE = b64("/9j/4AAQSkZJRgABAQAAAQABAAD/4QBuRXhpZgAATU0AKgAAAAgAAgEPAAIAAAAKAAAAJoglAAQAAAABAAAAMAAAAABTRUNSRVRDQU0AAAIAAQACAAAAAk4AAAAAAgAFAAAAAwAAAE4AAAAAAAAAOwAAAAEAAAATAAAAAQAAAAAAAAAB//4AD1NFQ1JFVENPTU1FTlT/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wgARCAAQABADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAgAF/8QAFQEBAQAAAAAAAAAAAAAAAAAABAb/2gAMAwEAAhADEAAAAcRwNR//xAAWEAEBAQAAAAAAAAAAAAAAAAAyABD/2gAIAQEAAQUCOm//xAAWEQADAAAAAAAAAAAAAAAAAAAAMnH/2gAIAQMBAT8BWH//xAAYEQACAwAAAAAAAAAAAAAAAABxsTEy4f/aAAgBAgEBPwG5esz/AP/EABYQAQEBAAAAAAAAAAAAAAAAAGEAEP/aAAgBAQAGPwI0v//EABgQAAMBAQAAAAAAAAAAAAAAAFHh8AAQ/9oACAEBAAE/IZC7IW//2gAMAwEAAgADAAAAEGv/xAAZEQABBQAAAAAAAAAAAAAAAAAxUXGx4fD/2gAIAQMBAT8Q0lQw/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPxBg/8QAGBAAAwEBAAAAAAAAAAAAAAAAMXHw4RD/2gAIAQEAAT8Qu4Q5dwh//9k=");
const PNG = b64("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAEnRFWHRDb21tZW50AFNFQ1JFVFRFWFRkff/FAAAAZmVYSWZNTQAqAAAACAACAQ8AAgAAAAoAAAAmiCUABAAAAAEAAAAwAAAAAFNFQ1JFVENBTQAAAgABAAIAAAACTgAAAAACAAUAAAADAAAATgAAAAAAAAA7AAAAAQAAABMAAAABAAAAAAAAAAEK40IEAAAAW0lEQVR4XpXSwQ3AIAxDUcMgYQ32P2UNWARUqVJbGhLj8383J2CoFNDLKqX2RvfIAI7MBY7MDXjzANJ8AGNWEBoD+MYGjtmCnfGAaQLwNzFYDAXeJqkIf9Xa2wQLYC8iuyM4aAAAAABJRU5ErkJggg==");
const WEBP = b64("UklGRhoBAABXRUJQVlA4WAoAAAAoAAAADwAADwAASUNDUFoAAABJQ0NTRUNSRVRJQ0NTRUNSRVRJQ0NTRUNSRVRJQ0NTRUNSRVRJQ0NTRUNSRVRJQ0NTRUNSRVRJQ0NTRUNSRVRJQ0NTRUNSRVRJQ0NTRUNSRVRJQ0NTRUNSRVRWUDhMKwAAAC8PwAMADzAeg/yP//kPHqhpG0mCvtAWykK48r9zeRQi+l+H59q6pqTghwQARVhJRmYAAABNTQAqAAAACAACAQ8AAgAAAAoAAAAmiCUABAAAAAEAAAAwAAAAAFNFQ1JFVENBTQAAAgABAAIAAAACTgAAAAACAAUAAAADAAAATgAAAAAAAAA7AAAAAQAAABMAAAABAAAAAAAAAAE=");

const has = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(Buffer.from(text, "latin1"));

describe("metadata tas bort ur profilbilder", () => {
  it("fixturerna innehåller verkligen metadata", () => {
    for (const img of [JPEG, PROGRESSIVE, PNG, WEBP]) expect(has(img, "SECRET")).toBe(true);
    expect(has(JPEG, "Exif")).toBe(true);
  });

  it("JPEG: EXIF/GPS, ICC, kommentar och data efter slutet tas bort, bilddatan behålls", () => {
    const r = stripImageMetadata(JPEG)!;
    expect(r.kind.mime).toBe("image/jpeg");
    for (const s of ["SECRET", "Exif", "ICC_PROFILE", "TRAILER"]) expect(has(r.bytes, s)).toBe(false);
    expect([...r.bytes.slice(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...r.bytes.slice(-2)]).toEqual([0xff, 0xd9]);
    // JFIF finns kvar (utan miniatyr) och längden är 16.
    expect([...r.bytes.slice(2, 6)]).toEqual([0xff, 0xe0, 0x00, 0x10]);
    // Den komprimerade datan (från SOS) är oförändrad.
    const sos = (b: Uint8Array) => Buffer.from(b).indexOf(Buffer.from([0xff, 0xda]));
    expect(Buffer.from(r.bytes.subarray(sos(r.bytes))).equals(Buffer.from(JPEG.subarray(sos(JPEG), JPEG.length - "TRAILERSECRET".length)))).toBe(true);
  });

  it("progressiv JPEG med flera scans behåller alla scans", () => {
    const r = stripJpeg(PROGRESSIVE)!;
    expect(has(r, "SECRET")).toBe(false);
    const count = (b: Uint8Array) => { let n = 0; for (let i = 0; i + 1 < b.length; i++) if (b[i] === 0xff && b[i + 1] === 0xda) n++; return n; };
    expect(count(r)).toBe(count(PROGRESSIVE));
    expect(count(r)).toBeGreaterThan(1);
  });

  it("PNG: text- och eXIf-chunkar tas bort, IHDR/IDAT/IEND behålls", () => {
    const r = stripImageMetadata(PNG)!;
    expect(r.kind.mime).toBe("image/png");
    for (const s of ["SECRET", "tEXt", "eXIf"]) expect(has(r.bytes, s)).toBe(false);
    for (const s of ["IHDR", "IDAT", "IEND"]) expect(has(r.bytes, s)).toBe(true);
    expect(stripPng(Uint8Array.from([...PNG, 1, 2, 3]))!.length).toBe(r.bytes.length);
  });

  it("WebP: EXIF- och ICC-chunkar tas bort, flaggorna nollställs och RIFF-storleken stämmer", () => {
    const r = stripImageMetadata(WEBP)!;
    expect(r.kind.mime).toBe("image/webp");
    for (const s of ["SECRET", "EXIF", "ICCP"]) expect(has(r.bytes, s)).toBe(false);
    const size = Buffer.from(r.bytes).readUInt32LE(4);
    expect(size + 8).toBe(r.bytes.length);
    const vp8x = Buffer.from(r.bytes).indexOf("VP8X");
    if (vp8x >= 0) expect(r.bytes[vp8x + 8] & 0x2c).toBe(0);
    expect(has(r.bytes, "VP8")).toBe(true);
  });

  it("trasiga eller okända filer godtas inte", () => {
    expect(stripImageMetadata(Uint8Array.from([1, 2, 3]))).toBeNull();
    expect(stripImageMetadata(JPEG.subarray(0, 200))).toBeNull(); // avklippt
    expect(stripImageMetadata(PNG.subarray(0, 40))).toBeNull();
    expect(stripWebp(WEBP.subarray(0, 30))).toBeNull();
    // En JPEG utan bilddata (bara EXIF) godtas inte.
    expect(stripJpeg(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x04, 0x45, 0x78, 0xff, 0xd9]))).toBeNull();
  });
});
