import { formatDayLong } from "@/domain/date-format";
import { formatSek } from "./money";

/** Semesterersättning enligt procentregeln (samma som i löneunderlaget). */
export const ECONOMY_HOLIDAY_PAY_PERCENT = 12;

/**
 * Ekonomiöversikt och regelbaserad rapport (ingen AI): omsättning från dagsavsluten och lönekostnad från arbetstiden,
 * jämfört med perioden före. Allt i heltal ören. Slutsatserna är fasta regler med fasta gränser, så samma siffror
 * alltid ger samma text och Admin kan se exakt varför en rad står där.
 */
export type EconomyDay = {
  date: string;
  /** Dagens summa ur dagsavslutet (senast inskickade). Null = inget avslut. */
  revenueOre: number | null;
  /** Momsen i dagens summa, om den angetts. Behövs för att visa omsättning utan moms som Statistik gör. */
  vatOre?: number | null;
  /** Lön på godkänd tid. */
  approvedLaborOre: number;
  /** Lön på tid som inte är godkänd än (registrerad tid × timlön). */
  preliminaryLaborOre: number;
  /** Dagen hade publicerade golfshoppass men inget dagsavslut (och har passerat). */
  missingClosing: boolean;
};

export type EconomyTotals = {
  revenueOre: number;
  laborOre: number;
  approvedLaborOre: number;
  preliminaryLaborOre: number;
  /** Dagar med dagsavslut. */
  closingDays: number;
  missingClosings: number;
};

/**
 * Samma regel som Statistik: omsättning UTAN moms när moms finns angiven på alla avslut som jämförs, annars INKLUSIVE moms.
 * Så visar Ekonomi och Statistik samma siffra för samma period.
 */
export function economyBasis(...groups: (readonly EconomyDay[])[]): "NET" | "GROSS" {
  return groups.every((days) => days.every((d) => d.revenueOre === null || (d.vatOre !== null && d.vatOre !== undefined))) ? "NET" : "GROSS";
}

/** Dagarna med omsättning i vald grund (utan moms = summa minus moms). */
export function withBasis(days: readonly EconomyDay[], basis: "NET" | "GROSS"): EconomyDay[] {
  return days.map((d) => (basis === "NET" && d.revenueOre !== null ? { ...d, revenueOre: d.revenueOre - (d.vatOre ?? 0) } : d));
}

export function totalsOf(days: readonly EconomyDay[]): EconomyTotals {
  const t = { revenueOre: 0, laborOre: 0, approvedLaborOre: 0, preliminaryLaborOre: 0, closingDays: 0, missingClosings: 0 };
  for (const d of days) {
    if (d.revenueOre !== null) {
      t.revenueOre += d.revenueOre;
      t.closingDays++;
    }
    t.approvedLaborOre += d.approvedLaborOre;
    t.preliminaryLaborOre += d.preliminaryLaborOre;
    if (d.missingClosing) t.missingClosings++;
  }
  t.laborOre = t.approvedLaborOre + t.preliminaryLaborOre;
  return t;
}

/** Procentuell förändring, avrundad till heltal. Null när jämförelsen saknar mening (inget att jämföra med). */
export function changePercent(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/** Lönekostnad som andel av omsättningen i procent (en decimal). Null utan omsättning. */
export function laborShare(laborOre: number, revenueOre: number): number | null {
  if (revenueOre <= 0) return null;
  return Math.round((laborOre / revenueOre) * 1000) / 10;
}

/** Lönekostnad inklusive semesterersättning (procentregeln). Arbetsgivaravgifter ingår inte (beror på ålder och år). */
export function withHolidayPay(laborOre: number): number {
  return Math.round(laborOre * (1 + ECONOMY_HOLIDAY_PAY_PERCENT / 100));
}

export type Observation = { tone: "good" | "info" | "warning"; text: string };

/** Gränser för reglerna (ändras här, testas i tests/unit/economy.test.ts). */
export const RULES = {
  /** Förändring i omsättning som räknas som tydlig (procent). */
  notableChange: 10,
  /** Lönekostnadens andel av omsättningen som är värd att uppmärksamma (procent). */
  highLaborShare: 35,
  /** Ökning av andelen i procentenheter som är värd att nämna. */
  laborShareJump: 5,
} as const;

const pct = (n: number) => `${n > 0 ? "+" : ""}${n} %`;
const share = (n: number) => `${String(n).replace(".", ",")} %`;

/** Rapportens slutsatser, i fast ordning: omsättning, bästa dag, lönekostnad, andel, saknat och väntande. */
export function buildObservations(input: {
  periodLabel: string;
  previousLabel: string;
  days: readonly EconomyDay[];
  current: EconomyTotals;
  previous: EconomyTotals;
  weekdayName: (date: string) => string;
}): Observation[] {
  const { current: c, previous: p } = input;
  const out: Observation[] = [];

  if (c.closingDays === 0) {
    out.push({ tone: "info", text: `Inga dagsavslut finns för ${input.periodLabel.toLowerCase()}, så omsättningen är okänd.` });
  } else {
    const ch = changePercent(c.revenueOre, p.revenueOre);
    const base = `Omsättningen var ${formatSek(c.revenueOre)} på ${c.closingDays} ${c.closingDays === 1 ? "dag" : "dagar"} med dagsavslut`;
    if (ch === null) out.push({ tone: "info", text: `${base}. Det finns inget att jämföra med för ${input.previousLabel.toLowerCase()}.` });
    else if (Math.abs(ch) >= RULES.notableChange) out.push({ tone: ch > 0 ? "good" : "warning", text: `${base}, ${pct(ch)} jämfört med ${input.previousLabel.toLowerCase()} (${formatSek(p.revenueOre)}).` });
    else out.push({ tone: "info", text: `${base}, ungefär som ${input.previousLabel.toLowerCase()} (${pct(ch)}).` });

    const withRevenue = input.days.filter((d) => d.revenueOre !== null);
    if (withRevenue.length >= 3) {
      const best = withRevenue.reduce((a, b) => (b.revenueOre! > a.revenueOre! ? b : a));
      const avg = Math.round(c.revenueOre / c.closingDays);
      out.push({ tone: "info", text: `Bästa dagen var ${formatDayLong(best.date)} med ${formatSek(best.revenueOre!)}. Snittet per dag var ${formatSek(avg)}.` });
    }
  }

  if (c.laborOre > 0) {
    const ch = changePercent(c.laborOre, p.laborOre);
    out.push({
      tone: "info",
      text: `Lönekostnaden (timlön före skatt) var ${formatSek(c.laborOre)}${ch !== null ? `, ${pct(ch)} jämfört med ${input.previousLabel.toLowerCase()}` : ""}. Med semesterersättning blir det ${formatSek(withHolidayPay(c.laborOre))}; arbetsgivaravgifter tillkommer.`,
    });
  }

  const s = laborShare(c.laborOre, c.revenueOre);
  const sp = laborShare(p.laborOre, p.revenueOre);
  if (s !== null) {
    if (s >= RULES.highLaborShare) out.push({ tone: "warning", text: `Lönekostnaden motsvarade ${share(s)} av omsättningen, vilket är högt (gräns ${RULES.highLaborShare} %).` });
    else if (sp !== null && s - sp >= RULES.laborShareJump) out.push({ tone: "warning", text: `Lönekostnaden motsvarade ${share(s)} av omsättningen, upp från ${share(sp)}.` });
    else out.push({ tone: "good", text: `Lönekostnaden motsvarade ${share(s)} av omsättningen${sp !== null ? ` (${share(sp)} perioden före)` : ""}.` });
  }

  if (c.missingClosings > 0) {
    out.push({ tone: "warning", text: `${c.missingClosings} ${c.missingClosings === 1 ? "dag saknar" : "dagar saknar"} dagsavslut trots att golfshopen hade pass. Omsättningen är därför för låg.` });
  }
  if (c.preliminaryLaborOre > 0) {
    out.push({ tone: "info", text: `${formatSek(c.preliminaryLaborOre)} av lönekostnaden är tid som inte är godkänd än. Godkänn under Godkänn tid och lön.` });
  }
  return out;
}
