import { compensationOre, formatSek } from "./money";
import { daysInPeriod } from "./report-period";
import { type TimeRules, unpaidBreakFor } from "./time-rules";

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
  /** Lön på godkänd tid. */
  approvedLaborOre: number;
  /** Lön på tid som inte är godkänd än (registrerad tid × timlön). */
  preliminaryLaborOre: number;
  /**
   * PROGNOS: lön för publicerade golfshoppass som inte har någon registrerad tid än (schemat × timlön, minus obetald rast).
   * Golfshopens tid registreras i efterhand, så mitt i månaden är det här den största delen av lönekostnaden.
   */
  plannedLaborOre?: number;
  /** Dagen hade publicerade golfshoppass men inget dagsavslut (och har passerat). */
  missingClosing: boolean;
};

export type EconomyTotals = {
  revenueOre: number;
  laborOre: number;
  approvedLaborOre: number;
  preliminaryLaborOre: number;
  /** Prognos enligt schemat för pass utan registrerad tid (ingår inte i laborOre). */
  plannedLaborOre: number;
  /** Lönekostnad (inklusive prognos) på dagar som har dagsavslut: underlaget för andelen av omsättningen. */
  laborOnClosingDaysOre: number;
  /** Dagar med dagsavslut. */
  closingDays: number;
  missingClosings: number;
};

export function totalsOf(days: readonly EconomyDay[]): EconomyTotals {
  const t = { revenueOre: 0, laborOre: 0, approvedLaborOre: 0, preliminaryLaborOre: 0, plannedLaborOre: 0, laborOnClosingDaysOre: 0, closingDays: 0, missingClosings: 0 };
  for (const d of days) {
    if (d.revenueOre !== null) {
      t.revenueOre += d.revenueOre;
      t.closingDays++;
      t.laborOnClosingDaysOre += d.approvedLaborOre + d.preliminaryLaborOre + (d.plannedLaborOre ?? 0);
    }
    t.approvedLaborOre += d.approvedLaborOre;
    t.preliminaryLaborOre += d.preliminaryLaborOre;
    t.plannedLaborOre += d.plannedLaborOre ?? 0;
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

/** Planerad lön för ett schemalagt pass: passets minuter minus obetald rast (samma regel som när tiden registreras) × timlön. */
export function plannedShiftCostOre(scheduledMinutes: number, hourlyRateOre: number, rules: TimeRules): number {
  if (scheduledMinutes <= 0) return 0;
  return compensationOre(scheduledMinutes - unpaidBreakFor(scheduledMinutes, rules), hourlyRateOre);
}

/**
 * Hur många av periodens första dagar som kan jämföras med perioden före. Null = perioden är slut (jämför hela).
 * För en pågående period räknas de dagar som gått, och idag bara om dagens avslut redan finns. Annars ser varje
 * påbörjad vecka eller månad ut som ett ras mot en hel period.
 */
export function comparableDays(period: { from: string; to: string }, today: string, todayHasClosing: boolean): number | null {
  if (today > period.to) return null;
  if (today < period.from) return 0;
  return daysInPeriod({ from: period.from, to: today }) - 1 + (todayHasClosing ? 1 : 0);
}

/** Korta belopp för diagramaxlar: hela kronor under 1 000 kr, en decimal under 10 tkr ("2,5 tkr"), sedan hela tkr och mn. */
export function formatShortKr(ore: number): string {
  const kr = ore / 100;
  if (Math.abs(kr) >= 1_000_000) return `${(kr / 1_000_000).toLocaleString("sv-SE", { maximumFractionDigits: 1 })} mn`;
  if (Math.abs(kr) >= 10_000) return `${Math.round(kr / 1_000).toLocaleString("sv-SE")} tkr`;
  if (Math.abs(kr) >= 1_000) return `${(Math.round(kr / 100) / 10).toLocaleString("sv-SE", { maximumFractionDigits: 1 })} tkr`;
  return `${Math.round(kr).toLocaleString("sv-SE")} kr`;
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
  /** Vad jämförelsen gäller, t.ex. "veckan före" eller "samma 7 dagar månaden före". */
  previousLabel: string;
  days: readonly EconomyDay[];
  /** Periodens siffror hittills (det som visas). */
  current: EconomyTotals;
  /** Perioden före, för samma antal dagar som `comparedCurrent`. */
  previous: EconomyTotals;
  /** Den del av perioden som jämförs (pågående period: dagarna som gått). Saknas = hela `current`. */
  comparedCurrent?: EconomyTotals;
  /** Perioden har just börjat: ingen jämförelse görs än. */
  noComparisonYet?: boolean;
  weekdayName: (date: string) => string;
}): Observation[] {
  const { current: c, previous: p } = input;
  const cc = input.comparedCurrent ?? c;
  const compare = (now: number, before: number) => (input.noComparisonYet ? null : changePercent(now, before));
  const prevLabel = input.previousLabel.toLowerCase();
  const out: Observation[] = [];

  if (input.noComparisonYet) out.push({ tone: "info", text: "Perioden har precis börjat, så ingen jämförelse med perioden före görs än." });

  if (c.closingDays === 0) {
    out.push({ tone: "info", text: `Inga dagsavslut finns för ${input.periodLabel.toLowerCase()}, så omsättningen är okänd.` });
  } else {
    const ch = compare(cc.revenueOre, p.revenueOre);
    const base = `Omsättningen var ${formatSek(c.revenueOre)} på ${c.closingDays} ${c.closingDays === 1 ? "dag" : "dagar"} med dagsavslut`;
    if (input.noComparisonYet) out.push({ tone: "info", text: `${base}.` });
    else if (ch === null) out.push({ tone: "info", text: `${base}. Det finns inget att jämföra med för ${prevLabel}.` });
    else if (Math.abs(ch) >= RULES.notableChange) out.push({ tone: ch > 0 ? "good" : "warning", text: `${base}, ${pct(ch)} jämfört med ${prevLabel} (${formatSek(p.revenueOre)}).` });
    else out.push({ tone: "info", text: `${base}, ungefär som ${prevLabel} (${pct(ch)}).` });

    const withRevenue = input.days.filter((d) => d.revenueOre !== null);
    if (withRevenue.length >= 3) {
      const best = withRevenue.reduce((a, b) => (b.revenueOre! > a.revenueOre! ? b : a));
      const avg = Math.round(c.revenueOre / c.closingDays);
      out.push({ tone: "info", text: `Bästa dagen var ${input.weekdayName(best.date)} ${best.date} med ${formatSek(best.revenueOre!)}. Snittet per dag var ${formatSek(avg)}.` });
    }
  }

  // Lönekostnaden jämförs inklusive prognosen på båda sidor (pass som inte registrerats än räknas enligt schemat).
  const total = c.laborOre + c.plannedLaborOre;
  if (total > 0) {
    const ch = compare(cc.laborOre + cc.plannedLaborOre, p.laborOre + p.plannedLaborOre);
    const versus = ch !== null ? `, ${pct(ch)} jämfört med ${prevLabel}` : "";
    const holiday = `Med semesterersättning blir det ${formatSek(withHolidayPay(total))}; arbetsgivaravgifter tillkommer.`;
    out.push({
      tone: "info",
      text:
        c.plannedLaborOre > 0
          ? `Lönekostnaden (timlön före skatt) är ${formatSek(total)} enligt prognosen: ${formatSek(c.laborOre)} för registrerad tid och ${formatSek(c.plannedLaborOre)} planerat enligt schemat för pass som inte registrerats än${versus}. ${holiday}`
          : `Lönekostnaden (timlön före skatt) var ${formatSek(c.laborOre)}${versus}. ${holiday}`,
    });
  }

  // Andelen räknas bara på dagar som har dagsavslut, så att dagar utan omsättning (saknat avslut, framtida dagar) inte blåser upp den.
  const s = laborShare(c.laborOnClosingDaysOre, c.revenueOre);
  const sp = input.noComparisonYet ? null : laborShare(p.laborOnClosingDaysOre, p.revenueOre);
  if (s !== null) {
    if (s >= RULES.highLaborShare) out.push({ tone: "warning", text: `Lönekostnaden motsvarade ${share(s)} av omsättningen, vilket är högt (gräns ${RULES.highLaborShare} %).` });
    else if (sp !== null && s - sp >= RULES.laborShareJump) out.push({ tone: "warning", text: `Lönekostnaden motsvarade ${share(s)} av omsättningen, upp från ${share(sp)}.` });
    else out.push({ tone: "good", text: `Lönekostnaden motsvarade ${share(s)} av omsättningen${sp !== null ? ` (${share(sp)} ${prevLabel})` : ""}.` });
  }

  if (c.missingClosings > 0) {
    out.push({ tone: "warning", text: `${c.missingClosings} ${c.missingClosings === 1 ? "dag saknar" : "dagar saknar"} dagsavslut trots att golfshopen hade pass. Omsättningen är därför för låg.` });
  }
  if (c.preliminaryLaborOre > 0) {
    out.push({ tone: "info", text: `${formatSek(c.preliminaryLaborOre)} av lönekostnaden är tid som inte är godkänd än. Godkänn under Godkänn tid och lön.` });
  }
  return out;
}
