import { dbDateToString } from "@/domain/time";
import type { DbClient } from "@/server/db-client";
import { ConflictError } from "@/server/errors";

/**
 * Samtidighet mellan månadslåsning och ändringar av tid i samma månad.
 *
 * Låsningen tar ett radlås (FOR UPDATE) på månadens `MonthlyPayrollReport` och läser registreringarna i SAMMA transaktion.
 * Allt som ändrar tid i en månad (godkänna, korrigera, extra tid, hämta från schemat) tar ett delat lås (FOR SHARE) på samma rad
 * och kontrollerar att månaden är öppen i SIN transaktion. Då kan en ändring aldrig hamna efter att underlaget frysts, och två
 * låsningar samtidigt blir en låsning och ett "redan låst". Finns ingen rad för månaden skapas en (DRAFT, alltså öppen) så att det
 * alltid finns något att låsa.
 */
export async function lockMonthRow(tx: DbClient, year: number, month: number, mode: "share" | "update"): Promise<{ id: string; status: string }> {
  await tx.monthlyPayrollReport.createMany({ data: [{ year, month }], skipDuplicates: true });
  const rows =
    mode === "update"
      ? await tx.$queryRaw<{ id: string; status: string }[]>`SELECT id, status::text AS status FROM "MonthlyPayrollReport" WHERE year = ${year} AND month = ${month} FOR UPDATE`
      : await tx.$queryRaw<{ id: string; status: string }[]>`SELECT id, status::text AS status FROM "MonthlyPayrollReport" WHERE year = ${year} AND month = ${month} FOR SHARE`;
  if (!rows[0]) throw new Error("Månadsrapporten kunde inte låsas.");
  return rows[0];
}

/** Inne i en transaktion: stoppar ändringen om arbetsdagens månad är låst, och håller månaden öppen tills transaktionen är klar. */
export async function assertMonthOpenTx(tx: DbClient, workDate: Date | string): Promise<void> {
  const d = typeof workDate === "string" ? workDate : dbDateToString(workDate);
  const row = await lockMonthRow(tx, Number(d.slice(0, 4)), Number(d.slice(5, 7)), "share");
  if (row.status === "LOCKED") throw new ConflictError("Månaden är låst. Ändringar görs som en justering i den låsta rapporten.");
}
