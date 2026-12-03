import "server-only";
import { addDaysToDateString, dateStringToDbDate, stockholmDateOf } from "@/domain/time";
import { getSettings, setDayOverride } from "@/modules/bollplockare/server/settings";
import type { PrismaClient } from "@/server/db-client";
import { createShift } from "@/server/services/shifts";

/**
 * UTVECKLING (bara lokal förhandsvisning): ser till att testprofilen har ett bollplockarpass idag som går att checka in på,
 * och låter rangen "stänga" om 15 minuter så att incheckning med QR-koden är öppen just nu.
 *  - onlyIfNeeded: skapa bara ett nytt pass om det inte redan finns ett oanvänt eller pågående pass idag.
 * Anropas bara efter att `isDevPreviewEnabled()` godkänt. Returnerar false om profilen saknar bollplockaranställning.
 */
export async function createPreviewTestShift(db: PrismaClient, userId: string, opts: { onlyIfNeeded?: boolean } = {}): Promise<boolean> {
  const admin = { id: userId, role: "ADMIN" as const };
  const employee = await db.employee.findFirst({ where: { userId, category: "BOLLPLOCKARE", status: "ACTIVE" }, select: { id: true } });
  if (!employee) return false;
  const now = new Date();
  const today = stockholmDateOf(now);

  const settings = await getSettings(db);
  const close = new Date(now.getTime() + 15 * 60_000);
  const hh = Number(new Intl.DateTimeFormat("sv-SE", { hour: "2-digit", hour12: false, timeZone: "Europe/Stockholm" }).format(close));
  const mm = new Intl.DateTimeFormat("sv-SE", { minute: "2-digit", timeZone: "Europe/Stockholm" }).format(close).padStart(2, "0");
  const closeTime = hh >= 6 ? `${String(hh).padStart(2, "0")}:${mm}` : "23:59";
  await setDayOverride(db, admin, { date: today, closed: false, closeTime: settings.checkInMarginMinutes >= 15 ? closeTime : "23:59", note: "Testdag (förhandsvisning)" }, now);

  if (opts.onlyIfNeeded) {
    const usable = await db.shift.findFirst({
      where: {
        assignedEmployeeId: employee.id,
        localDate: dateStringToDbDate(today),
        cancelledAt: null,
        OR: [{ workTimeEntry: { is: null } }, { workTimeEntry: { is: { registeredEndsAt: null } } }],
      },
      select: { id: true },
    });
    if (usable) return true;
  }
  await createShift(db, admin, { employeeId: employee.id, date: today, from: "11:00", to: "15:00", publish: true, confirmWarnings: true, now: new Date(addDaysToDateString(today, -1) + "T12:00:00Z") });
  return true;
}
