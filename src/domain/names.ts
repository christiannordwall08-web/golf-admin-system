/** Svensk genitiv av ett namn: "Erik" blir "Eriks", men namn som slutar på s, x eller z får inget extra s ("Elis pass", "Max pass"). */
export function genitive(name: string): string {
  const n = name.trim();
  return /[sxzSXZ]$/.test(n) ? n : `${n}s`;
}
