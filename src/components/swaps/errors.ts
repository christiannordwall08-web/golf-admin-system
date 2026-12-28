import type { FlashErrors } from "@/domain/flash";

/** Felkoder (`?fel=`) när Admin beslutar om ett passbyte. Texterna är tjänstens egna; se `src/domain/flash.ts`. */
export const SWAP_DECISION_ERRORS: FlashErrors = {
  "finns-inte": "Förfrågan finns inte.",
  "inte-svarat": "Kollegan har inte svarat än.",
  "redan-avgjord": "Förfrågan är redan avgjord.",
  anledning: "Ange en anledning när du nekar.",
  "andring-byter-inte": "En ändringsbegäran byter inte ansvarig.",
  "ingen-kollega": "Ingen kollega har tagit passet.",
  "pass-andrat": "Passet har ändrats sedan förfrågan skickades. Be om en ny förfrågan.",
  "inte-fragarens": "Passet tillhör inte längre den som frågade.",
  "kollegans-pass-saknas": "Kollegans pass saknas.",
  "kollegans-pass-bytt": "Kollegans pass har bytt ansvarig.",
  "kollegan-inaktiv": "Kollegan är inte aktiv.",
  "kollegan-krock": "Kollegan har fått ett krockande pass sedan förfrågan.",
  "fragaren-krock": "Den som frågade har fått ett krockande pass sedan förfrågan.",
  andrades: "Passet ändrades just nu.",
  "pass-installt": "Passet är inställt.",
  "pass-ej-publicerat": "Passet är inte publicerat än.",
  "pass-har-tid": "Passet har redan en tidsregistrering.",
  "pass-har-varit": "Passet har redan varit.",
  "kollegas-pass-installt": "Kollegans pass är inställt.",
  "kollegas-pass-ej-publicerat": "Kollegans pass är inte publicerat än.",
  "kollegas-pass-har-tid": "Kollegans pass har redan en tidsregistrering.",
  "kollegas-pass-har-varit": "Kollegans pass har redan varit.",
};
