/**
 * Varning till Admin om sena tider för minderåriga bollplockare. Systemet har inget födelsedatum, så det kan inte veta vem som är
 * under 18 och spärrar därför ingenting: det säger bara till när rangens tider gör att bollplockarna arbetar sent.
 *
 * Arbetsmiljöverkets föreskrifter om minderårigas arbetsmiljö (AFS 2012:3) har gränser för nattarbete: den som inte har gått ut
 * grundskolan (skolplikten) får inte arbeta mellan 20 och 06, och övriga under 18 i regel inte mellan 22 och 06 (med vissa undantag).
 * Kontrollera mot gällande lagtext. Bollplockarna checkar in strax före stängning och arbetar tills bollarna är plockade, så en
 * stängningstid nära gränsen räcker för att arbetet hamnar efter den.
 */
export type LateWorkWarning = { level: "SCHOOL_AGE" | "UNDER_18"; latestClose: string; message: string };

export function minorLateWorkWarning(closeTimes: readonly (string | null | undefined)[]): LateWorkWarning | null {
  const times = closeTimes.filter((t): t is string => typeof t === "string" && /^\d{2}:\d{2}$/.test(t)).sort();
  const latest = times[times.length - 1];
  if (!latest) return null;
  const shown = latest.replace(":", ".");
  if (latest >= "21:30") {
    return {
      level: "UNDER_18",
      latestClose: latest,
      message: `Rangen stänger som senast kl ${shown}. Då arbetar bollplockarna efter kl 22. Bollplockare under 18 får i regel inte arbeta mellan 22 och 06, och de som går i grundskolan inte efter kl 20. Schemalägg inte minderåriga de dagarna.`,
    };
  }
  if (latest >= "19:30") {
    return {
      level: "SCHOOL_AGE",
      latestClose: latest,
      message: `Rangen stänger som senast kl ${shown}. Då arbetar bollplockarna efter kl 20. Bollplockare som går i grundskolan får inte arbeta mellan 20 och 06. Schemalägg dem inte de dagarna.`,
    };
  }
  return null;
}
