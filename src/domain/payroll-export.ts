import { DateTime } from "luxon";
import { STOCKHOLM_TZ } from "./time";

/**
 * Löneexport: semesterersättning och PAXml. Rena funktioner utan databas.
 *
 * SEMESTERERSÄTTNING (procentregeln, semesterlagen): timanställda utan kollektivavtal får 12 % av lönen ovanpå.
 * Appen visar beloppet i löneunderlaget (Excel/CSV) som kontroll och för den som räknar lönen för hand.
 * Lönesystemet räknar den ALLTID själv när det läser in timmarna: lägg därför aldrig in beloppet en gång till där.
 *
 * PAXML (svensk standard för löneunderlag, version 2.2): godkända timmar per anställd och dag som tidtransaktioner med
 * standardkoden ARB (arbetad tid). Läses in av t.ex. Fortnox Lön och Visma Lön. `anstid` är personens anställningsnummer
 * i LÖNESYSTEMET (inte appens id). Lönesystemet räknar lön och semesterersättning utifrån timmarna.
 */

export const HOLIDAY_PAY_PERCENT = 12;

/** Semesterersättning i ören, avrundad till närmaste öre (halva bort från noll). Fungerar även för negativa justeringar. */
export function holidayPayOre(compensationOre: number, percent = HOLIDAY_PAY_PERCENT): number {
  if (!Number.isSafeInteger(compensationOre)) throw new Error("Beloppet måste vara ett heltal i ören.");
  const raw = (Math.abs(compensationOre) * percent) / 100;
  return Math.sign(compensationOre) * Math.round(raw);
}

export const PAXML_DEFAULT_TIME_CODE = "ARB";

export type PaxmlLine = { payrollEmployeeNumber: string; date: string; minutes: number };

const xml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c] as string);

/** Hundradels timmar som text med två decimaler och punkt (PAXml använder decimalpunkt): 167 -> "1.67". */
const hoursText = (hundredths: number) => `${hundredths < 0 ? "-" : ""}${Math.floor(Math.abs(hundredths) / 100)}.${String(Math.abs(hundredths) % 100).padStart(2, "0")}`;

/**
 * Fördelar en persons minuter per dag på hundradels timmar så att SUMMAN blir personens totala tid avrundad till två decimaler
 * (största rest-metoden). Varje dag avrundas uppåt eller nedåt med högst en hundradel. Utan det kan många korta pass ge för lite
 * tid i lönesystemet: 20 dagar à 50 min blir 20 × 0,83 = 16,60 h i stället för 16,67 h. Bara heltal, inga flyttal.
 */
export function hundredthsPerDay(minutes: readonly number[]): number[] {
  // 1 minut = 100/60 = 5/3 hundradels timme.
  const floorDiv = (a: number, b: number) => Math.floor(a / b);
  const parts = minutes.map((m, i) => ({ i, base: floorDiv(m * 5, 3), rest: m * 5 - 3 * floorDiv(m * 5, 3) }));
  const total = minutes.reduce((n, m) => n + m, 0) * 5;
  const target = floorDiv(total, 3) + (total - 3 * floorDiv(total, 3) === 2 ? 1 : 0); // avrundat till närmaste hundradel
  const out = parts.map((p) => p.base);
  let left = target - out.reduce((n, h) => n + h, 0);
  for (const p of [...parts].sort((a, b) => b.rest - a.rest || a.i - b.i)) {
    if (left <= 0) break;
    if (p.rest === 0) continue;
    out[p.i]++;
    left--;
  }
  return out;
}

/** Exporttidpunkten som Stockholms lokaltid utan tidszon, som PAXml förväntar sig ("2026-11-02T08:30:00"). */
export const paxmlTimestamp = (at: Date) => DateTime.fromJSDate(at, { zone: STOCKHOLM_TZ }).toFormat("yyyy-MM-dd'T'HH:mm:ss");

/**
 * Bygger en PAXml-fil (format LÖNIN, version 2.2) med en tidtransaktion per anställd och dag.
 * Flera rader samma dag för samma person slås ihop. Rader med 0 minuter tas bort. Sorterat på anställningsnummer och datum.
 */
export function buildPaxml(input: { lines: readonly PaxmlLine[]; exportedAt: Date; timeCode?: string; companyName?: string }): string {
  const code = (input.timeCode ?? PAXML_DEFAULT_TIME_CODE).trim().toUpperCase();
  if (!/^[A-ZÅÄÖ0-9_]{2,12}$/.test(code)) throw new Error("Ogiltig tidkod.");
  const merged = new Map<string, PaxmlLine>();
  for (const l of input.lines) {
    const nr = l.payrollEmployeeNumber.trim();
    if (!nr) throw new Error("Anställningsnummer saknas.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(l.date)) throw new Error(`Ogiltigt datum: ${l.date}`);
    const key = `${nr}|${l.date}`;
    const prev = merged.get(key);
    merged.set(key, { payrollEmployeeNumber: nr, date: l.date, minutes: (prev?.minutes ?? 0) + l.minutes });
  }
  const rows = [...merged.values()]
    .filter((l) => l.minutes !== 0)
    .sort((a, b) => a.payrollEmployeeNumber.localeCompare(b.payrollEmployeeNumber, "sv", { numeric: true }) || a.date.localeCompare(b.date));
  const header = [
    "  <header>",
    "    <format>LÖNIN</format>",
    "    <version>2.2</version>",
    `    <datum>${paxmlTimestamp(input.exportedAt)}</datum>`,
    input.companyName ? `    <foretagnamn>${xml(input.companyName)}</foretagnamn>` : null,
    "  </header>",
  ].filter(Boolean);
  // Timmarna avrundas per person (inte per dag), så att personens summa i lönesystemet stämmer med Excel.
  const hundredths = new Map<PaxmlLine, number>();
  const byPerson = new Map<string, PaxmlLine[]>();
  for (const l of rows) byPerson.set(l.payrollEmployeeNumber, [...(byPerson.get(l.payrollEmployeeNumber) ?? []), l]);
  for (const days of byPerson.values()) hundredthsPerDay(days.map((d) => d.minutes)).forEach((h, i) => hundredths.set(days[i], h));
  const trans = rows.map(
    (l) => `    <tidtrans anstid="${xml(l.payrollEmployeeNumber)}">\n      <tidkod>${xml(code)}</tidkod>\n      <datum>${l.date}</datum>\n      <timmar>${hoursText(hundredths.get(l)!)}</timmar>\n    </tidtrans>`,
  );
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<paxml xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.paxml.se/2.2/paxml.xsd">',
    ...header,
    "  <tidtransaktioner>",
    ...trans,
    "  </tidtransaktioner>",
    "</paxml>",
    "",
  ].join("\n");
}
