/**
 * PDF:ens standardtypsnitt (Helvetica) klarar bara Windows-1252. Svenska bokstäver finns där, men inte t.ex.
 * smala mellanslag eller matematiskt minus som Intl ibland skriver. Allt annat ersätts, så att en PDF aldrig går sönder
 * på ett namn eller en kommentar.
 */
const EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

export function pdfSafe(text: string): string {
  return text
    .replace(/[   ]/g, " ")
    .replace(/−/g, "-")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/./gu, (c) => (c.codePointAt(0)! <= 0xff && c.codePointAt(0)! >= 0x20) || EXTRA.has(c) ? c : "?");
}

/** Radbryter text till en given bredd (mätt med typsnittets egen bredd). */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const words = pdfSafe(text).split(" ");
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (measure(next) <= maxWidth || !line) line = next;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}
