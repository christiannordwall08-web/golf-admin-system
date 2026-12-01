import type { DbClient } from "@/server/db-client";

/** Är månaden låst för löneunderlag? (`MonthlyPayrollReport.status = LOCKED`.) */
export async function isMonthLocked(db: DbClient, year: number, month: number): Promise<boolean> {
  const r = await db.monthlyPayrollReport.findUnique({ where: { year_month: { year, month } }, select: { status: true } });
  return r?.status === "LOCKED";
}

/** Är någon av datumen ("YYYY-MM-DD") i en låst månad? */
export async function anyDateInLockedMonth(db: DbClient, dates: readonly string[]): Promise<boolean> {
  const months = [...new Set(dates.map((d) => d.slice(0, 7)))];
  for (const m of months) if (await isMonthLocked(db, Number(m.slice(0, 4)), Number(m.slice(5, 7)))) return true;
  return false;
}
