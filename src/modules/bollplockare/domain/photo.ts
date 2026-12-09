/**
 * Foto vid utcheckning (färdig yta). Bara JPEG. Platsinformation (EXIF/GPS) och annan metadata tas bort ur filen på servern,
 * oavsett om telefonen redan gjort det. Rena funktioner utan databas.
 */
export const MAX_WORK_PHOTO_BYTES = 4 * 1024 * 1024;

export type PreparedPhoto = { bytes: Uint8Array; size: number };
export type PhotoProblem = "NOT_JPEG" | "TOO_LARGE" | "BROKEN";

/**
 * JPEG-markörer som behålls: allt som behövs för att visa bilden (SOFn, DHT, DQT, DRI, JFIF och Adobe-färgrymd).
 * APP1 (EXIF/XMP), kommentarer och övriga APPn tas bort, även mellan scan-segmenten i progressiva bilder.
 */
const KEEP = (m: number) =>
  m === 0xc4 || m === 0xdb || m === 0xdd || m === 0xe0 /* JFIF */ || m === 0xee /* Adobe (färgrymd) */ || (m >= 0xc0 && m <= 0xcf && m !== 0xc8 && m !== 0xcc);

/**
 * Skriver om en JPEG med bara de segment som behövs för att visa den. Läsningen slutar vid bildens första EOI (FFD9): det som
 * kommer efter (en bifogad bild med egen EXIF, MPF-bilder, "motion photo", tillverkarens data) kommer aldrig med.
 * Komprimerad bilddata efter SOS kopieras byte för byte fram till nästa riktiga markör (FF00 och RSTn hör till bilddatan).
 */
export function stripJpegMetadata(input: Uint8Array): Uint8Array | null {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return null;
  const out: number[] = [0xff, 0xd8];
  let i = 2;
  let sawScan = false;
  while (i < input.length) {
    if (input[i] !== 0xff) return null;
    while (i < input.length && input[i] === 0xff) i++; // utfyllnad
    if (i >= input.length) return null;
    const marker = input[i];
    i++;
    if (marker === 0xd9) {
      if (!sawScan) return null;
      out.push(0xff, 0xd9);
      return Uint8Array.from(out); // allt efter första EOI ignoreras
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // markörer utan längd
    if (i + 1 >= input.length) return null;
    const len = (input[i] << 8) | input[i + 1];
    if (!(len >= 2) || i + len > input.length) return null;
    if (marker === 0xda) {
      // Start of scan: huvudet, sedan komprimerad bilddata fram till nästa markör.
      sawScan = true;
      out.push(0xff, marker);
      for (let k = i; k < i + len; k++) out.push(input[k]);
      i += len;
      while (i < input.length) {
        const b = input[i];
        if (b !== 0xff) {
          out.push(b);
          i++;
          continue;
        }
        const nextByte = input[i + 1];
        if (nextByte === undefined) return null;
        if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
          out.push(0xff, nextByte); // FF00 (utfylld byte) och omstartsmarkörer hör till bilddatan
          i += 2;
          continue;
        }
        if (nextByte === 0xff) {
          i++; // utfyllnad före en markör
          continue;
        }
        break; // en riktig markör: hanteras av den yttre slingan
      }
      continue;
    }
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
