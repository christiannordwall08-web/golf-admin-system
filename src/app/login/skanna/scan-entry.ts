import { isScanPath, scanLoggedInPath } from "@/domain/scan";
import { SCAN_SESSION_MS } from "@/server/auth/constants";

/**
 * Vad som händer när skyltens QR-kod öppnas (`/bollplockare/checka/<kod>` utan `?inloggad=1`). Proxyn skickar hit, och
 * `route.ts` gör utloggningen på servern: sessionen återkallas i databasen och kakan tas bort med samma attribut som den sattes med.
 *
 * - Ingen giltig session: till bollplockarnas inloggning (som tar personen tillbaka till skylten).
 * - Adminsession: rörs inte (Admin loggas aldrig ut av att öppna skyltens adress). Admin skickas till sin startsida.
 * - Anställdsession som skapades nyss (inom en scanning-inloggnings livslängd): släpps igenom. Det gör att den som precis loggat in
 *   med en inloggningslapp, eller precis loggat in vid skylten, inte loggas ut igen.
 * - Annars: utloggning och ny inloggning (varje scanning börjar med en ny inloggning).
 */
export const FRESH_LOGIN_MS = SCAN_SESSION_MS;

export type ScanEntry =
  | { kind: "LOGIN"; next: string; logout: boolean }
  | { kind: "PASS"; to: string }
  | { kind: "ADMIN" }
  | { kind: "INVALID" };

export function decideScanEntry(
  next: string | null | undefined,
  session: { context: "ADMIN" | "EMPLOYEE"; createdAt: Date } | null,
  now: Date,
): ScanEntry {
  if (!next || !next.startsWith("/") || next.startsWith("//") || !isScanPath(next)) return { kind: "INVALID" };
  const path = next.split("?")[0]!;
  if (!session) return { kind: "LOGIN", next: path, logout: false };
  if (session.context === "ADMIN") return { kind: "ADMIN" };
  const age = now.getTime() - session.createdAt.getTime();
  if (age >= 0 && age < FRESH_LOGIN_MS) return { kind: "PASS", to: scanLoggedInPath(path) };
  return { kind: "LOGIN", next: path, logout: true };
}

/** Bollplockarnas inloggning med skylten som mål. */
export function scanLoginUrl(next: string): string {
  return `/login/anstalld/bollplockare?next=${encodeURIComponent(next)}`;
}
