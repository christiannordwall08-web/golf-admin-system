import { type ImageKind, detectImage } from "./daily-closing";

/**
 * Tar bort metadata ur en bild (JPEG, PNG, WebP) utan att koda om den och utan externa bibliotek. Kvar blir bara det som
 * behövs för att visa bilden. Bort tas bland annat EXIF (med GPS-position och tidpunkt), XMP, IPTC, ICC-profiler,
 * kommentarer, textfält, miniatyrbilder och allt som ligger efter bildens slut. Rena funktioner utan databas.
 * Returnerar null om filen inte går att tolka säkert (då ska den inte sparas).
 */
export type CleanImage = { bytes: Uint8Array; kind: ImageKind };

export function stripImageMetadata(input: Uint8Array): CleanImage | null {
  const kind = detectImage(input);
  if (!kind) return null;
  const bytes = kind.ext === "jpg" ? stripJpeg(input) : kind.ext === "png" ? stripPng(input) : stripWebp(input);
  return bytes ? { bytes, kind } : null;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const ascii = (b: Uint8Array, from: number, len: number) => String.fromCharCode(...b.subarray(from, from + len));

// ---------------------------------------------------------------------------------------------------------------------
// JPEG
// ---------------------------------------------------------------------------------------------------------------------

/** Segment som behövs för att avkoda bilden: SOFn, DHT, DAC, DQT, DNL, DRI, DHP, EXP. (SOS hanteras för sig.) */
const keepJpegSegment = (m: number) => (m >= 0xc0 && m <= 0xcf && m !== 0xc8) || (m >= 0xdb && m <= 0xdf);

/**
 * JPEG: behåller kodningssegmenten och den komprimerade bilddatan (även progressiva bilder med flera scans). APP0 (JFIF)
 * skrivs om utan miniatyrbild, APP14 (Adobe, färgrymd) behålls. Alla andra APPn (EXIF/XMP i APP1, ICC/MPF i APP2, IPTC i
 * APP13 m.fl.) och kommentarer tas bort, liksom allt efter slutmarkören.
 */
export function stripJpeg(input: Uint8Array): Uint8Array | null {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return null;
  const parts: Uint8Array[] = [Uint8Array.of(0xff, 0xd8)];
  let i = 2;
  let sawFrame = false;
  let sawScan = false;
  while (i < input.length) {
    if (input[i] !== 0xff) return null;
    while (i < input.length && input[i] === 0xff) i++; // utfyllnad
    if (i >= input.length) return null;
    const marker = input[i++];
    if (marker === 0xd9) {
      if (!sawFrame || !sawScan) return null;
      parts.push(Uint8Array.of(0xff, 0xd9));
      return concat(parts); // allt efter slutmarkören (t.ex. tillverkarens bilagor) tas bort
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // markörer utan innehåll som inte behövs här
    if (marker === 0xd8 || marker === 0x00) return null;
    if (i + 2 > input.length) return null;
    const len = (input[i] << 8) | input[i + 1];
    if (len < 2 || i + len > input.length) return null;
    const segment = input.subarray(i, i + len); // längdfältet + innehåll
    i += len;

    if (marker === 0xe0) {
      // JFIF: version, enhet och upplösning behålls, miniatyrbilden tas bort. Andra APP0 (t.ex. JFXX-miniatyrer) tas bort.
      if (len >= 16 && ascii(segment, 2, 5) === "JFIF\0") {
        parts.push(Uint8Array.of(0xff, 0xe0, 0x00, 0x10), segment.subarray(2, 14), Uint8Array.of(0x00, 0x00));
      }
      continue;
    }
    if (marker === 0xee) {
      if (len >= 7 && ascii(segment, 2, 5) === "Adobe") parts.push(Uint8Array.of(0xff, marker), segment);
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) sawFrame = true;
    if (marker === 0xda) {
      if (!sawFrame) return null;
      sawScan = true;
      parts.push(Uint8Array.of(0xff, marker), segment);
      // Komprimerad data fram till nästa markör. FF00 (utfyllt FF) och RSTn hör till datan.
      const start = i;
      while (i < input.length) {
        if (input[i] === 0xff && i + 1 < input.length) {
          const n = input[i + 1];
          if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      if (i >= input.length) return null; // ingen slutmarkör
      parts.push(input.subarray(start, i));
      continue;
    }
    if (keepJpegSegment(marker)) parts.push(Uint8Array.of(0xff, marker), segment);
    // Övrigt (APP1–APP13, APP15, COM, JPGn) tas bort.
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------------------------------------------------

/** Chunkar som behövs för att visa bilden rätt. Text (tEXt/zTXt/iTXt), eXIf, tIME, iCCP, pHYs, animation m.m. tas bort. */
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "sBIT"]);

export function stripPng(input: Uint8Array): Uint8Array | null {
  if (input.length < 8 + 12 + 12) return null;
  const parts: Uint8Array[] = [input.subarray(0, 8)];
  let i = 8;
  let first = true;
  while (i + 12 <= input.length) {
    const len = ((input[i] << 24) >>> 0) + (input[i + 1] << 16) + (input[i + 2] << 8) + input[i + 3];
    const type = ascii(input, i + 4, 4);
    if (!/^[A-Za-z]{4}$/.test(type) || len > input.length - i - 12) return null;
    if (first && type !== "IHDR") return null;
    first = false;
    const end = i + 12 + len;
    if (PNG_KEEP.has(type)) parts.push(input.subarray(i, end));
    i = end;
    if (type === "IEND") return concat(parts); // allt efter IEND tas bort
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// WebP
// ---------------------------------------------------------------------------------------------------------------------

/** Chunkar som behövs för att visa bilden. ICCP, EXIF och XMP tas bort (och deras flaggor i VP8X nollställs). */
const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF"]);
const VP8X_ICC = 0x20;
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

export function stripWebp(input: Uint8Array): Uint8Array | null {
  if (input.length < 20 || ascii(input, 0, 4) !== "RIFF" || ascii(input, 8, 4) !== "WEBP") return null;
  const riffSize = (input[4] | (input[5] << 8) | (input[6] << 16) | (input[7] << 24)) >>> 0;
  const end = Math.min(input.length, 8 + riffSize); // allt efter RIFF-blocket tas bort
  const chunks: Uint8Array[] = [];
  let i = 12;
  let image = false;
  while (i + 8 <= end) {
    const type = ascii(input, i, 4);
    const size = (input[i + 4] | (input[i + 5] << 8) | (input[i + 6] << 16) | (input[i + 7] << 24)) >>> 0;
    const padded = size + (size & 1);
    if (size > end - i - 8) return null;
    const chunkEnd = Math.min(end, i + 8 + padded);
    if (WEBP_KEEP.has(type)) {
      const chunk = input.slice(i, chunkEnd);
      if (type === "VP8X") {
        if (size < 10) return null;
        chunk[8] &= ~(VP8X_ICC | VP8X_EXIF | VP8X_XMP) & 0xff;
      }
      if (type === "VP8 " || type === "VP8L" || type === "ANMF") image = true;
      chunks.push(chunk.length === 8 + padded ? chunk : concat([chunk, new Uint8Array(8 + padded - chunk.length)]));
    }
    i += 8 + padded;
  }
  if (!image) return null;
  const body = concat(chunks);
  const size = 4 + body.length;
  const header = Uint8Array.of(0x52, 0x49, 0x46, 0x46, size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff, 0x57, 0x45, 0x42, 0x50);
  return concat([header, body]);
}
