/**
 * Foto vid utcheckning (färdig yta). Bara JPEG. Platsinformation (EXIF/GPS) och annan metadata tas bort ur filen på servern,
 * oavsett om telefonen redan gjort det. Rena funktioner utan databas.
 */
export const MAX_WORK_PHOTO_BYTES = 4 * 1024 * 1024;

export type PreparedPhoto = { bytes: Uint8Array; size: number };
export type PhotoProblem = "NOT_JPEG" | "TOO_LARGE" | "BROKEN";

/** JPEG-markörer som behålls: allt som behövs för att visa bilden. APP1 (EXIF/XMP), kommentarer och övriga APPn tas bort. */
const KEEP = (m: number) =>
  m === 0xc4 || m === 0xdb || m === 0xdd || m === 0xe0 /* JFIF */ || m === 0xee /* Adobe (färgrymd) */ || (m >= 0xc0 && m <= 0xcf && m !== 0xc8 && m !== 0xcc);

export function stripJpegMetadata(input: Uint8Array): Uint8Array | null {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return null;
  const out: number[] = [0xff, 0xd8];
  let i = 2;
  while (i < input.length) {
    if (input[i] !== 0xff) return null;
    while (input[i] === 0xff) i++; // utfyllnad
    const marker = input[i];
    i++;
    if (marker === 0xd9) {
      out.push(0xff, 0xd9);
      return Uint8Array.from(out);
    }
    if (marker === 0xda) {
      // Start of scan: huvudet följs av komprimerad bilddata till slutet. Allt från och med här behålls oförändrat.
      const len = (input[i] << 8) | input[i + 1];
      if (Number.isNaN(len) || i + len > input.length) return null;
      out.push(0xff, marker);
      for (let k = i; k < input.length; k++) out.push(input[k]);
      return out[out.length - 2] === 0xff && out[out.length - 1] === 0xd9 ? Uint8Array.from(out) : null;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // markörer utan längd
    const len = (input[i] << 8) | input[i + 1];
    if (!(len >= 2) || i + len > input.length) return null;
    if (KEEP(marker)) {
      out.push(0xff, marker);
      for (let k = i; k < i + len; k++) out.push(input[k]);
    }
    i += len;
  }
  return null;
}

export function prepareWorkPhoto(bytes: Uint8Array): { ok: true; photo: PreparedPhoto } | { ok: false; problem: PhotoProblem; message: string } {
  if (bytes.length > MAX_WORK_PHOTO_BYTES) return { ok: false, problem: "TOO_LARGE", message: "Bilden är för stor. Ta en ny bild." };
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return { ok: false, problem: "NOT_JPEG", message: "Bilden måste vara en vanlig foto-fil (JPEG). Ta en ny bild med kameran." };
  const clean = stripJpegMetadata(bytes);
  if (!clean) return { ok: false, problem: "BROKEN", message: "Bilden gick inte att läsa. Ta en ny bild." };
  return { ok: true, photo: { bytes: clean, size: clean.length } };
}

/** Lagringsnyckel: bollplockare/foto/{år}/{månad}/{pass-id}-{slump}.jpg (bara tecken som lagringen godtar). */
export function workPhotoKey(workDate: string, sessionId: string, random: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) throw new RangeError("Ogiltigt datum");
  if (!/^[a-z0-9]{8,40}$/.test(sessionId) || !/^[a-f0-9]{8,32}$/.test(random)) throw new RangeError("Ogiltigt id");
  return `bollplockare/foto/${workDate.slice(0, 4)}/${workDate.slice(5, 7)}/${sessionId}-${random}.jpg`;
}

/** Namn jämförs utan hänsyn till stora/små bokstäver och extra mellanslag ("anna  svensson" = "Anna Svensson"). */
export function sameName(typed: string, account: string): boolean {
  const norm = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("sv-SE");
  return norm(typed).length > 0 && norm(typed) === norm(account);
}
