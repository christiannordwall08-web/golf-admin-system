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

/** Timmar med två decimaler och punkt (PAXml använder decimalpunkt). */
const hours = (minutes: number) => (Math.round((minutes / 60) * 100) / 100).toFixed(2);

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
    `    <datum>${input.exportedAt.toISOString().slice(0, 19)}</datum>`,
    input.companyName ? `    <foretagnamn>${xml(input.companyName)}</foretagnamn>` : null,
    "  </header>",
  ].filter(Boolean);
  const trans = rows.map(
    (l) => `    <tidtrans anstid="${xml(l.payrollEmployeeNumber)}">\n      <tidkod>${xml(code)}</tidkod>\n      <datum>${l.date}</datum>\n      <timmar>${hours(l.minutes)}</timmar>\n    </tidtrans>`,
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
