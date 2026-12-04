/**
 * Oskärpekontroll utan AI: variansen av Laplace-filtrerad gråskala. En skarp bild av ett kvitto har många tydliga
 * kanter (hög varians), en suddig bild har mjuka övergångar (låg varians). Räknas i webbläsaren på en nedskalad bild,
 * så att ingen bild behöver skickas någonstans. Resultatet är ett RÅD: personalen kan ändå skicka bilden, och Admin ser
 * en märkning ("Kan vara suddig") i granskningen. Gränsvärdet är provat på kvittobilder i ~800 px bredd.
 */
export const BLUR_THRESHOLD = 60;
/** Bilden skalas ned till högst så här många pixlar på längsta sidan innan mätningen (snabbt och jämförbart). */
export const SHARPNESS_SAMPLE_MAX_SIDE = 800;

/** Gråskala (0–255) ur RGBA-pixlar, samma vikter som för luminans. */
export function rgbaToGray(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Uint8Array {
  if (rgba.length !== width * height * 4) throw new RangeError("Fel antal pixlar.");
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
  return gray;
}

/** Varians av Laplace-svaret (4-grannskap) över bildens inre pixlar. Avrundas till heltal. 0 för för små bilder. */
export function laplacianVariance(gray: Uint8Array, width: number, height: number): number {
  if (gray.length !== width * height) throw new RangeError("Fel antal pixlar.");
  if (width < 3 || height < 3) return 0;
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const v = gray[i - width] + gray[i + width] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
      sum += v;
      sumSq += v * v;
      n++;
    }
  }
  const mean = sum / n;
  return Math.round(sumSq / n - mean * mean);
}

export function isBlurry(score: number | null | undefined): boolean {
  return score !== null && score !== undefined && score < BLUR_THRESHOLD;
}

/** Tolkar värdet som webbläsaren skickar med formuläret. Ogiltigt eller saknat = ingen mätning (null), aldrig ett fel. */
export function parseSharpness(raw: unknown): number | null {
  if (typeof raw !== "string" || !/^\d{1,7}$/.test(raw)) return null;
  return Number(raw);
}

/** Storlek att skala ned till (behåller proportionerna, förstorar aldrig). */
export function sampleSize(width: number, height: number, maxSide = SHARPNESS_SAMPLE_MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
