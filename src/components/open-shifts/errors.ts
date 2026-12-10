import type { FlashErrors, FlashPattern } from "@/domain/flash";
import { ELIGIBILITY_MESSAGES } from "@/domain/open-shifts";

/** Felkoder (`?fel=`) för personalens Lediga pass. Texterna är tjänstens egna; se `src/domain/flash.ts`. */
export const EMPLOYEE_OPEN_SHIFT_ERRORS: FlashErrors = {
  "finns-inte": "Det lediga passet finns inte.",
  "hann-fore": "Någon annan hann före, eller passet är indraget.",
  "hann-fore-andrat": "Någon annan hann före, eller passet ändrades just nu.",
  "redan-besked": "Du har redan fått besked om det här passet.",
  "ingen-anmalan": "Du har ingen aktiv anmälan på passet.",
  "inte-ledigt": ELIGIBILITY_MESSAGES.NOT_OPEN,
  borjat: ELIGIBILITY_MESSAGES.ALREADY_STARTED,
  "ingen-anstallning": ELIGIBILITY_MESSAGES.NO_EMPLOYMENT,
  inaktiv: ELIGIBILITY_MESSAGES.INACTIVE,
  "annan-grupp": ELIGIBILITY_MESSAGES.CATEGORY_MISMATCH,
  krockar: ELIGIBILITY_MESSAGES.OVERLAP,
  ledig: ELIGIBILITY_MESSAGES.ON_LEAVE,
};

/** Databasens överlappsskydd säger "Personen har redan ett pass som krockar…": för personalen är det samma sak som `krockar`. */
export const EMPLOYEE_OPEN_SHIFT_PATTERNS: readonly FlashPattern[] = [[/pass som krockar/, "krockar"]];

/** Felkoder (`?fel=`) för Admins sida om ett ledigt pass (tillsätta, välja person, dra in). */
export const ADMIN_OPEN_SHIFT_ERRORS: FlashErrors = {
  "finns-inte": "Det lediga passet finns inte.",
  "personen-finns-inte": "Personen finns inte.",
  "anmalan-finns-inte": "Anmälan finns inte.",
  "anmalan-inaktiv": "Anmälan är inte längre aktiv.",
  "personen-krock": "Personen har fått ett pass som krockar.",
  "personen-har-pass": "Personen har redan ett pass som krockar med det här.",
  "personen-ledig": "Personen har ansökt om eller fått ledigt den dagen.",
  "personen-inaktiv": "Personen är inte aktiv.",
  "personen-annan-grupp": "Personen hör till en annan grupp.",
  "personen-ingen-anstallning": "Personen har ingen anställning i gruppen.",
  "inte-ledigt": "Passet är inte längre ledigt.",
  borjat: "Passet har redan börjat.",
  "pass-andrat": "Ett av personens pass ändrades just nu. Försök igen.",
  "hann-fore": "Någon annan hann före, eller passet ändrades just nu.",
  anledning: "Skriv en kort anledning.",
  "redan-avgjort": "Passet är redan tillsatt eller indraget.",
  andrades: "Passet ändrades just nu. Ladda om sidan.",
};

/** "Jag väljer" säger "<namn>: <hinder>.", och tillsättning från en anmälan kan ge personalens text: samma hinder, samma kod. */
const exact = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
export const ADMIN_OPEN_SHIFT_PATTERNS: readonly FlashPattern[] = [
  [/: Har ett pass som krockar\.$/, "personen-krock"],
  [/: Har ansökt om eller fått ledigt\.$/, "personen-ledig"],
  [/: Inte aktiv\.$/, "personen-inaktiv"],
  [/: Annan grupp\.$/, "personen-annan-grupp"],
  [/: Passet är inte ledigt\.$/, "inte-ledigt"],
  [/: Passet har börjat\.$/, "borjat"],
  [/: Ingen anställning\.$/, "personen-ingen-anstallning"],
  [exact(ELIGIBILITY_MESSAGES.NOT_OPEN), "inte-ledigt"],
  [exact(ELIGIBILITY_MESSAGES.ALREADY_STARTED), "borjat"],
  [exact(ELIGIBILITY_MESSAGES.NO_EMPLOYMENT), "personen-ingen-anstallning"],
  [exact(ELIGIBILITY_MESSAGES.INACTIVE), "personen-inaktiv"],
  [exact(ELIGIBILITY_MESSAGES.CATEGORY_MISMATCH), "personen-annan-grupp"],
];
