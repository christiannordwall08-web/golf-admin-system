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
    .replace(/./gu, (c) => {
      const cp = c.codePointAt(0)!;
      // WinAnsi: skrivbara ASCII-tecken och Latin-1 från U+00A0. Styrtecken (U+007F, C1 U+0080–U+009F) kan inte kodas.
      return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || EXTRA.has(c) ? c : "?";
    });
}

/** Delar ett ord som är bredare än raden i bitar som får plats (tecken för tecken). */
function splitLongWord(word: string, maxWidth: number, measure: (s: string) => number): string[] {
  const parts: string[] = [];
  let part = "";
  for (const ch of word) {
    if (part && measure(part + ch) > maxWidth) {
      parts.push(part);
      part = ch;
    } else part += ch;
  }
  if (part) parts.push(part);
  return parts;
}

/** Radbryter text till en given bredd (mätt med typsnittets egen bredd). */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const words = pdfSafe(text).split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    // Ett ord utan mellanslag som är bredare än raden (en länk, en lång sifferrad) bryts, annars går det utanför sidan.
    const pieces = measure(word) > maxWidth ? splitLongWord(word, maxWidth, measure) : [word];
    for (const w of pieces) {
      const next = line ? `${line} ${w}` : w;
      if (measure(next) <= maxWidth || !line) line = next;
      else {
        lines.push(line);
        line = w;
      }
    }
  }
  if (line) lines.push(line);
  return lines;
}
