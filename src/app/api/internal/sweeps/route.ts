import { timingSafeEqual } from "node:crypto";
import { runBollplockareSweeps } from "@/modules/bollplockare/server/sweeps";
import { addDaysToDateString, stockholmDateOf } from "@/domain/time";
import { getDb } from "@/server/db";
import { getStorage } from "@/server/storage/file-storage";
import { applyDueEmploymentEnds } from "@/server/services/employee-admin";
import { registerScheduledTime } from "@/server/services/payroll";
import { runMonthEndSweeps } from "@/server/services/monthly-report";
import { runScheduleSweeps } from "@/server/services/schedule-flow";
import { deliverPendingEmails, emailConfig, smtpSender } from "@/server/services/email";
import { deliverPendingPush, pushConfig, webPushSender } from "@/server/services/push";

/**
 * Schemalagda kontroller (påminnelser, uteblivna incheckningar, rensning av gamla foton och positioner). Hämtar även Golfshops tid från schemat. Anropas av en cron-tjänst:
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
  const now = new Date();
  // Varje steg körs för sig: ett steg som kastar får inte stoppa övriga. Felet loggas utan meddelande (kan innehålla personuppgifter).
  const failed: string[] = [];
  const step = async <T,>(name: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (e) {
      failed.push(name);
      console.error(`Schemalagd kontroll misslyckades: ${name} (${e instanceof Error ? e.name : "okänt fel"})`);
      return null;
    }
  };
  const result = await step("bollplockare", () => runBollplockareSweeps(db, now, getStorage()));
  // Golfshops arbetstid är schemat: avslutade pass de senaste 40 dagarna får en preliminär registrering att godkänna.
  const today = stockholmDateOf(now);
  const scheduledTime = await step("schemalagd tid", () => registerScheduledTime(db, null, { from: addDaysToDateString(today, -40), to: today }));
  // Anställningar vars slutdatum passerat spärras även när ingen har öppnat en sida.
  const employmentEnds = await step("slutdatum för anställning", () => applyDueEmploymentEnds(db, now));
  // Påminnelse till Admin när nästa månads schema ska ut, och till personal som inte svarat på sitt schema.
  const scheduleFlow = await step("schemaflöde", () => runScheduleSweeps(db));
  // Vid månadsskiftet: föregående månads rapport är klar att granska.
  const monthEnd = await step("månadsskifte", () => runMonthEndSweeps(db));
  // Pushnotiser som inte hann skickas direkt (t.ex. vid en omstart). Gör ingenting om push inte är påslaget.
  const push = await step("push", async () => {
    const config = pushConfig();
    return config ? await deliverPendingPush(db, webPushSender(config)) : null;
  });
  // Mejl som inte hann skickas direkt eller som misslyckades. Gör ingenting om mejl inte är påslaget.
  const email = await step("mejl", async () => {
    const mail = emailConfig();
    return mail ? await deliverPendingEmails(db, smtpSender(mail), process.env.APP_URL ?? "http://localhost:3000") : null;
  });
  return Response.json({ ...result, scheduledTime, employmentEnds, scheduleFlow, monthEnd, push, email, failed }, { headers: { "Cache-Control": "no-store" } });
}
