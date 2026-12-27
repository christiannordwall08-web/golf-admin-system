import { kronorToOre } from "./money";
import { addDaysToDateString } from "./time";

/** Största tillåtna bild (efter att telefonen komprimerat den). */
export const MAX_CLOSING_IMAGE_BYTES = 10 * 1024 * 1024;
/** Högsta dagssumma som godtas (skydd mot skrivfel). 10 miljoner kr. */
export const MAX_DAY_TOTAL_ORE = 1_000_000_000;
/** Ett avslut kan skickas in för idag och några dagar bakåt (om det glömdes), aldrig framåt. */
export const CLOSING_DAYS_BACK = 3;

export type ImageKind = { mime: "image/jpeg" | "image/png" | "image/webp"; ext: "jpg" | "png" | "webp" };

/**
 * Avgör bildtyp ur filens FÖRSTA BYTE, aldrig ur filnamn eller klientens angivna typ (de kan vara falska).
 * Bara JPEG, PNG och WebP godtas. Annat (PDF, HTML, SVG, körbara filer) avvisas.
 */
export function detectImage(bytes: Uint8Array): ImageKind | null {
  const at = (i: number) => bytes[i];
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (
    bytes.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => at(i) === b)
  ) {
    return { mime: "image/png", ext: "png" };
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(at(0), at(1), at(2), at(3)) === "RIFF" &&
    String.fromCharCode(at(8), at(9), at(10), at(11)) === "WEBP"
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

/**
 * HEIC/HEIF (iPhones eget bildformat) känns igen på ISO-boxen "ftyp" och märket, så att personalen får ett begripligt
 * meddelande i stället för "ingen bild". Formatet kan inte visas i alla webbläsare eller i PDF och tas därför inte emot.
 */
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1", "avif"]);
export function isHeic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const s = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  return s(4, 8) === "ftyp" && HEIC_BRANDS.has(s(8, 12));
}

export const HEIC_MESSAGE = "HEIC-bilder (iPhone) kan inte tas emot. Ta bilden direkt med kameran här, eller spara den som JPEG.";

/** EXIF-orienteringen (1–8) ur ett APP1-segments innehåll ("Exif\0\0" + TIFF). Null om den saknas eller inte går att läsa. */
function exifOrientation(app1: Uint8Array): number | null {
  if (app1.length < 14 || String.fromCharCode(...app1.subarray(0, 6)) !== "Exif\0\0") return null;
  const t = app1.subarray(6);
  const le = t[0] === 0x49 && t[1] === 0x49;
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return null;
  const u16 = (o: number) => (o + 2 > t.length ? -1 : le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
  const u32 = (o: number) => (o + 4 > t.length ? -1 : le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16)) + t[o + 3] * 0x1000000 : t[o] * 0x1000000 + ((t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]));
  const ifd = u32(4);
  const count = u16(ifd);
  if (ifd < 8 || count < 0) return null;
  for (let k = 0; k < count; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > t.length) return null;
    if (u16(e) === 0x0112 && u16(e + 2) === 3) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** Ett minimalt EXIF-block med bara orienteringen (inga andra uppgifter), så att en rensad bild ändå visas rättvänd. */
function orientationApp1(orientation: number): Uint8Array {
  // FF E1, längd 34: "Exif\0\0", TIFF (MM, 42, IFD på 8), 1 post: 0x0112 SHORT 1 = orientering, nästa IFD 0.
  return Uint8Array.from([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
}

type JpegWalk = { segments: Uint8Array[]; orientation: number | null };

/**
 * Går igenom en JPEG markör för markör. Behåller bara det som behövs för att visa bilden: tabeller, ramhuvud,
 * bilddata (även flera scan-avsnitt i progressiva bilder), JFIF (APP0), Adobe (APP14) och färgprofil (ICC i APP2).
 * EXIF/XMP (APP1: plats, telefonmodell, tid), IPTC, kommentarer och allt efter bildens slut (EOI) tas bort.
 * Null om filen inte är en hel JPEG.
 */
function walkJpeg(input: Uint8Array): JpegWalk | null {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return null;
  const segments: Uint8Array[] = [input.subarray(0, 2)];
  let orientation: number | null = null;
  let i = 2;
  while (i < input.length) {
    if (input[i] !== 0xff) return null;
    while (i < input.length && input[i] === 0xff) i++; // utfyllnad
    if (i >= input.length) return null;
    const marker = input[i++];
    if (marker === 0xd9) {
      segments.push(Uint8Array.from([0xff, 0xd9]));
      return { segments, orientation };
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // markörer utan längd (hör inte hemma här)
    if (i + 2 > input.length) return null;
    const len = (input[i] << 8) | input[i + 1];
    if (len < 2 || i + len > input.length) return null;
    const body = input.subarray(i + 2, i + len);
    const app = marker >= 0xe0 && marker <= 0xef;
    const keep =
      (!app && marker !== 0xfe) ||
      marker === 0xe0 ||
      marker === 0xee ||
      (marker === 0xe2 && String.fromCharCode(...body.subarray(0, 12)) === "ICC_PROFILE\0");
    if (marker === 0xe1 && orientation === null) orientation = exifOrientation(body);
    if (keep) segments.push(Uint8Array.from([0xff, marker]), input.subarray(i, i + len));
    i += len;
    if (marker === 0xda) {
      // Bilddata fram till nästa riktiga markör (FF00 är en kodad byte och FFD0–FFD7 är omstartsmarkörer i datan).
      let j = i;
      while (j + 1 < input.length && !(input[j] === 0xff && input[j + 1] !== 0x00 && (input[j + 1] < 0xd0 || input[j + 1] > 0xd7))) j++;
      if (j + 1 >= input.length) return null;
      segments.push(input.subarray(i, j));
      i = j;
    }
  }
  return null;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * Tar bort metadata ur en JPEG på servern (webbläsaren gör redan om bilden, men servern litar inte på klienten).
 * Är bilden vriden med EXIF behålls BARA orienteringen, så att den fortfarande visas rättvänd. Null om filen är trasig.
 */
export function sanitizeJpeg(input: Uint8Array): Uint8Array | null {
  const walk = walkJpeg(input);
  if (!walk) return null;
  const [soi, ...rest] = walk.segments;
  return concat(walk.orientation && walk.orientation !== 1 ? [soi, orientationApp1(walk.orientation), ...rest] : [soi, ...rest]);
}

/** EXIF-orienteringen i en JPEG (1 = rättvänd), för att kunna rotera bilden i PDF:en. 1 om den saknas. */
export function jpegOrientation(input: Uint8Array): number {
  return walkJpeg(input)?.orientation ?? 1;
}

/** "12 345,50" -> ören. Avvisar negativa tal, text och orimligt stora belopp. */
export function parseDayTotal(input: string): { ok: true; ore: number } | { ok: false; message: string } {
  if (!input.trim()) return { ok: false, message: "Ange dagens summa i kronor." };
  try {
    const ore = kronorToOre(input.replace(/ /g, " ").replace(/\s*kr$/i, ""));
    if (ore > MAX_DAY_TOTAL_ORE) return { ok: false, message: "Beloppet är för stort. Kontrollera dagens summa." };
    return { ok: true, ore };
  } catch {
    return { ok: false, message: "Dagens summa ska vara ett belopp i kronor, t.ex. 12 345,50." };
  }
}

export type ClosingSplit = { shopSalesOre: number | null; rangeSalesOre: number | null; vatOre: number | null };

/**
 * Uppdelningen ur kvittot: golfshopens och rangens försäljning (tillsammans = dagens summa) och momsen som ingår. Alla tre är valfria:
 * lämnas golfshop och range tomma sparas ingen uppdelning (statistiken märker då dagen). Anges den ena ska den andra anges, och de ska
 * summera till dagens summa (kr, inklusive moms). Momsen får inte vara större än dagens summa.
 */
export function parseClosingSplit(totalOre: number, input: { shop: string; range: string; vat: string }): { ok: true; split: ClosingSplit } | { ok: false; message: string } {
  const one = (raw: string, name: string): { ok: true; ore: number | null } | { ok: false; message: string } => {
    if (!raw.trim()) return { ok: true, ore: null };
    try {
      const ore = kronorToOre(raw.replace(/ /g, " ").replace(/\s*kr$/i, ""));
      return ore > MAX_DAY_TOTAL_ORE ? { ok: false, message: `Beloppet för ${name} är för stort.` } : { ok: true, ore };
    } catch {
      return { ok: false, message: `${name[0].toUpperCase()}${name.slice(1)} ska vara ett belopp i kronor, t.ex. 12 345,50.` };
    }
  };
  const shop = one(input.shop, "golfshopen");
  if (!shop.ok) return shop;
  const range = one(input.range, "rangen");
  if (!range.ok) return range;
  const vat = one(input.vat, "momsen");
  if (!vat.ok) return vat;
  if ((shop.ore === null) !== (range.ore === null)) return { ok: false, message: "Fyll i både golfshopen och rangen (skriv 0 om det inte såldes något), eller lämna båda tomma." };
  if (shop.ore !== null && range.ore !== null && shop.ore + range.ore !== totalOre) {
    return { ok: false, message: "Golfshopen och rangen ska tillsammans vara dagens summa. Kontrollera beloppen." };
  }
  if (vat.ore !== null && vat.ore > totalOre) return { ok: false, message: "Momsen kan inte vara större än dagens summa." };
  return { ok: true, split: { shopSalesOre: shop.ore, rangeSalesOre: range.ore, vatOre: vat.ore } };
}

/** Datumen ett avslut kan gälla (idag och några dagar bakåt), senast först. */
export function allowedClosingDates(today: string): string[] {
  return Array.from({ length: CLOSING_DAYS_BACK + 1 }, (_, i) => addDaysToDateString(today, -i));
}

export function isAllowedClosingDate(date: string, today: string): boolean {
  return allowedClosingDates(today).includes(date);
}

/** Lagringsnyckel: dagsavslut/{år}/{månad}/{dag}/dagsavslut-{id}.{ext}. Bara siffror, bokstäver och bindestreck i id. */
export function closingStorageKey(workDate: string, id: string, ext: ImageKind["ext"]): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) throw new RangeError("Ogiltigt datum");
  if (!/^[a-f0-9-]{8,64}$/.test(id)) throw new RangeError("Ogiltigt id");
  const [y, m, d] = workDate.split("-");
  return `dagsavslut/${y}/${m}/${d}/dagsavslut-${id}.${ext}`;
}
