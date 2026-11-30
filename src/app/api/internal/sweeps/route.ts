import { timingSafeEqual } from "node:crypto";
import { runBollplockareSweeps } from "@/modules/bollplockare/server/sweeps";
import { addDaysToDateString, stockholmDateOf } from "@/domain/time";
import { getDb } from "@/server/db";
import { registerScheduledTime } from "@/server/services/payroll";

/**
 * Schemalagda kontroller (påminnelser, uteblivna incheckningar, rensning av gamla positioner). Hämtar även Golfshops tid från schemat. Anropas av en cron-tjänst:
 *   curl -X POST -H "Authorization: Bearer $SWEEP_SECRET" https://<adress>/api/internal/sweeps
 * Utan SWEEP_SECRET (minst 24 tecken) är vägen avstängd. Kontrollerna körs även när Admin eller bollplockare öppnar sin panel.
 */
export async function POST(request: Request) {
  const secret = process.env.SWEEP_SECRET;
  if (!secret || secret.length < 24) return new Response("Not found", { status: 404 });
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return new Response("Forbidden", { status: 403 });
  const db = getDb();
  const result = await runBollplockareSweeps(db);
  // Golfshops arbetstid är schemat: avslutade pass de senaste 40 dagarna får en preliminär registrering att godkänna.
  const today = stockholmDateOf(new Date());
  const scheduledTime = await registerScheduledTime(db, null, { from: addDaysToDateString(today, -40), to: today });
  return Response.json({ ...result, scheduledTime }, { headers: { "Cache-Control": "no-store" } });
}
