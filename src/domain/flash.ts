/**
 * Felmeddelanden efter en omdirigering (`?fel=<kod>`). Adressen bär bara en kort KOD som slås upp här på servern, aldrig
 * fritext: annars kan vem som helst skicka en länk som visar valfri text i systemets egen felruta. Samma mönster som
 * `?klart=<kod>`. En okänd kod ger ett generellt meddelande.
 *
 * Åtgärden översätter tjänstens fel till en kod med `flashErrorCode` (exakt meddelande i tabellen, annars ett mönster,
 * annars en kod efter feltypen) och sidan visar texten med `flashErrorText`.
 */

export type FlashErrors = Readonly<Record<string, string>>;
export type FlashPattern = readonly [RegExp, string];

/** Fel som inte finns i sidans tabell: efter feltypen (AppError.code), annars "fel". */
export const GENERIC_FLASH_ERRORS = {
  behorighet: "Du har inte behörighet att göra detta.",
  saknas: "Det du försökte ändra finns inte längre. Ladda om sidan.",
  krock: "Någon annan ändrade samtidigt. Ladda om sidan och försök igen.",
  fel: "Det gick inte att genomföra. Ladda om sidan och försök igen.",
} as const satisfies FlashErrors;

const CODE = /^[a-z0-9-]{1,40}$/;

const own = (table: FlashErrors, key: string): string | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/** Koden för ett fel: tabellens kod om meddelandet finns där, annars första mönster som passar, annars en generell kod. */
export function flashErrorCode(error: { code?: string; message: string }, known: FlashErrors, patterns: readonly FlashPattern[] = []): string {
  const exact = Object.keys(known).find((k) => known[k] === error.message && CODE.test(k));
  if (exact) return exact;
  const pattern = patterns.find(([re, code]) => re.test(error.message) && own(known, code) !== undefined);
  if (pattern) return pattern[1];
  switch (error.code) {
    case "FORBIDDEN":
    case "UNAUTHENTICATED":
      return "behorighet";
    case "NOT_FOUND":
      return "saknas";
    case "CONFLICT":
      return "krock";
    default:
      return "fel";
  }
}

/** Texten för en kod ur adressen. Ingen kod: undefined. Okänd kod: det generella meddelandet. */
export function flashErrorText(code: string | string[] | undefined, known: FlashErrors): string | undefined {
  if (code === undefined || code === "") return undefined;
  const c = Array.isArray(code) ? (code[0] ?? "") : code;
  if (!CODE.test(c)) return GENERIC_FLASH_ERRORS.fel;
  return own(known, c) ?? own(GENERIC_FLASH_ERRORS, c) ?? GENERIC_FLASH_ERRORS.fel;
}
