/**
 * Skalar ned och kodar om en bild till JPEG i webbläsaren innan den laddas upp. Det ger tre saker på en gång:
 *  - en liten fil (telefoner med 48–200 megapixel ger bilder på 10 MB och mer, som annars inte går att skicka),
 *  - ingen metadata (EXIF med plats, telefonmodell och tid följer inte med när bilden ritas om på en canvas),
 *  - rättvänd bild (EXIF-orienteringen tillämpas när bilden läses in, så pixlarna ligger rätt även i PDF).
 * Ingen bild skickas någonstans för detta. Återanvänds av dagsavslut och kan användas för profil- och rangfoto.
 * Funktionerna högst upp är rena (testas i tests/unit/image-resize.test.ts); resten kräver en webbläsare.
 */

/** Längsta sida efter nedskalning. Räcker gott för att läsa ett kvitto, och ger normalt 0,5–2 MB. */
export const DEFAULT_MAX_EDGE = 2500;
/** JPEG-kvalitet (0–1). */
export const DEFAULT_JPEG_QUALITY = 0.85;

/** Nya mått så att längsta sidan blir högst maxEdge, med samma proportioner. Förstorar aldrig. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  if (!(width > 0) || !(height > 0) || !(maxEdge > 0)) throw new RangeError("Ogiltiga mått.");
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** HEIC/HEIF (iPhones eget format) känns igen på typ eller filändelse. Alla webbläsare kan inte läsa formatet. */
export function isHeicLike(file: { name: string; type: string }): boolean {
  return /^image\/hei[cf](-sequence)?$/i.test(file.type) || /\.(heic|heif)$/i.test(file.name);
}

/** Filnamnet med ändelsen .jpg (för den omkodade bilden). */
export function jpegFileName(name: string): string {
  const base = name.replace(/\.[^./\\]*$/, "").replace(/[\u0000-\u001f]/g, "").slice(0, 120);
  return `${base || "bild"}.jpg`;
}

export type ResizeResult =
  | { ok: true; file: File; width: number; height: number }
  /** UNREADABLE: webbläsaren kunde inte läsa bilden (t.ex. HEIC i en webbläsare utan stöd, eller en trasig fil). */
  | { ok: false; reason: "UNREADABLE" };

type Drawable = { source: CanvasImageSource; width: number; height: number; release: () => void };

/** Läser in bilden med EXIF-orienteringen tillämpad. Först createImageBitmap, annars ett <img> (äldre Safari). */
async function decode(file: Blob): Promise<Drawable | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch {
      // prövar med <img> nedan
    }
  }
  if (typeof Image === "undefined") return null;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    // <img> följer EXIF-orienteringen (CSS image-orientation: from-image är standard), och naturalWidth/Height är de vridna måtten.
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

/**
 * Skalar ned bilden till högst `maxEdge` på längsta sidan och kodar om den som JPEG. Bilden blir alltid omkodad
 * (även en liten bild), så att metadata alltid tas bort och orienteringen alltid är tillämpad.
 */
export async function resizeImageToJpeg(file: Blob & { name?: string }, options: { maxEdge?: number; quality?: number } = {}): Promise<ResizeResult> {
  const drawable = await decode(file);
  if (!drawable) return { ok: false, reason: "UNREADABLE" };
  try {
    const { width, height } = fitWithin(drawable.width, drawable.height, options.maxEdge ?? DEFAULT_MAX_EDGE);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { ok: false, reason: "UNREADABLE" };
    ctx.fillStyle = "#fff"; // genomskinliga delar (PNG) blir vita i stället för svarta i JPEG
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(drawable.source, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", options.quality ?? DEFAULT_JPEG_QUALITY));
    // Utan stöd för JPEG ger toBlob PNG: räkna det som misslyckat hellre än att skicka fel typ.
    if (!blob || blob.type !== "image/jpeg") return { ok: false, reason: "UNREADABLE" };
    return { ok: true, file: new File([blob], jpegFileName(file.name ?? "bild"), { type: "image/jpeg" }), width, height };
  } catch {
    return { ok: false, reason: "UNREADABLE" };
  } finally {
    drawable.release();
  }
}
