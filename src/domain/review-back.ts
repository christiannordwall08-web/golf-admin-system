import { safeInternalPath } from "./roles";

/**
 * Granskning av ett pass: man ska komma tillbaka till listan man kom ifrån (t.ex. "Kräver granskning"), inte till en annan sida.
 * Listan skickar med sin egen adress i `tillbaka`. Bara interna adresser under /admin/ godtas (skydd mot omdirigering till en annan sajt).
 */
export function reviewBackPath(raw: string | null | undefined): string | null {
  const p = safeInternalPath(raw, "");
  if (!p || p.includes("..")) return null;
  return p === "/admin" || p.startsWith("/admin/") || p.startsWith("/admin?") ? p : null;
}

/** Adressen till passet, med vägen tillbaka till listan man kom från. */
export function reviewHref(entryId: string, backTo: string): string {
  return `/admin/bollplockare/pass/${entryId}?tillbaka=${encodeURIComponent(backTo)}`;
}

/** Texten på länken tillbaka. */
export function reviewBackLabel(path: string): string {
  if (path.includes("status=NEEDS_REVIEW")) return "Tillbaka till granskningslistan";
  if (path.startsWith("/admin/rapporter/person/")) return "Tillbaka till månadsrapporten";
  if (path.startsWith("/admin/rapporter")) return "Tillbaka till tid och lön";
  return "Tillbaka";
}
