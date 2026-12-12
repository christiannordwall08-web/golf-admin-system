/**
 * En färg per verksamhet, överallt (schema, märken, diagram, fördelningsstaplar):
 * golfshop = grön, rangen (bollplockare) = blå, summa/totalt = neutral. Röd används bara för fel och brister.
 */
export const ENTITY_COLORS = {
  GOLFSHOP: { dot: "bg-brand-600", chip: "bg-brand-100 text-brand-900 border-brand-200", text: "text-brand-700" },
  BOLLPLOCKARE: { dot: "bg-info-700", chip: "bg-info-50 text-info-700 border-info-200", text: "text-info-700" },
  TOTAL: { dot: "bg-stone-600", chip: "bg-stone-100 text-stone-700 border-stone-200", text: "text-stone-700" },
} as const;
