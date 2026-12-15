/** Öre som text i kronor för ett formulärfält ("12345,50"), tom sträng om värdet saknas. */
export function oreToKronorInput(ore: number | null): string {
  if (ore === null) return "";
  const kr = Math.trunc(ore / 100);
  const rest = ore % 100;
  return rest === 0 ? String(kr) : `${kr},${String(rest).padStart(2, "0")}`;
}
