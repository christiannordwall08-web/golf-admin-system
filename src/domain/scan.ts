/**
 * Skyltens QR-kod öppnar `/bollplockare/checka/<kod>`. Varje scanning ska börja med en ny inloggning:
 * den som scannar loggas ut och får logga in igen. Efter inloggningen kommer man tillbaka hit med `?inloggad=1`
 * (det betyder bara "inloggningen är precis gjord", behörigheten kontrolleras ändå på servern).
 * Inloggningen från en scanning är kortlivad och blir en vanlig inloggning först när personen trycker Checka in.
 */
export const SCAN_PATH_PREFIX = "/bollplockare/checka/";
export const SCAN_LOGGED_IN_PARAM = "inloggad";

/** Är sökvägen skyltens scanningssida? (Bara sökvägen, utan fråga.) */
export function isScanPath(path: string | null | undefined): boolean {
  if (!path) return false;
  const p = path.split("?")[0] ?? "";
  return p.startsWith(SCAN_PATH_PREFIX) && p.length > SCAN_PATH_PREFIX.length;
}

/** Sökvägen att skicka till direkt efter en scanning-inloggning: samma sida med `?inloggad=1`. */
export function scanLoggedInPath(path: string): string {
  return `${path.split("?")[0]}?${SCAN_LOGGED_IN_PARAM}=1`;
}
