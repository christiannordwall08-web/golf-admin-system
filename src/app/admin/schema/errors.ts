import type { FlashErrors, FlashPattern } from "@/domain/flash";

/** Felkoder (`?flodefel=`) för schemats läge: fastställa och påminna. Se `src/domain/flash.ts`. */
export const SCHEDULE_FLOW_ERRORS: FlashErrors = {
  "redan-faststallt": "Schemat är redan fastställt.",
  "publicera-forst": "Publicera schemat först. Personalen har inte fått det än.",
  opublicerade: "Det finns pass som inte är publicerade. Publicera dem först.",
  "andring-begard": "Någon har bett om en ändring. Lös den under Passbyten först.",
  obesvarade: "Alla pass är inte besvarade. Skicka en påminnelse, eller fastställ ändå.",
  "schema-saknas": "Schemat finns inte.",
  "alla-svarat": "Alla har svarat. Det finns ingen att påminna.",
};

/** Meddelanden med antal eller namn. */
export const SCHEDULE_FLOW_PATTERNS: readonly FlashPattern[] = [
  [/pass som inte är publicerade/, "opublicerade"],
  [/pass är inte besvarade/, "obesvarade"],
];

/** Felkoder (`?fel=`) för schemaförslaget när det läggs in. */
export const SCHEDULE_SUGGEST_ERRORS: FlashErrors = {
  manad: "Ogiltig månad.",
  tider: "Sluttiden måste vara efter starttiden.",
  antal: "Antal personer per dag ska vara mellan 1 och 6.",
  veckodag: "Välj minst en veckodag.",
};
