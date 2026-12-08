import { EMAIL_MAX_AGE_HOURS, EMAIL_NOTIFICATION_TYPES, type EmailMessage, buildNotificationEmail, isValidSender } from "@/domain/email";
import type { PrismaClient } from "@/server/db-client";

/**
 * Mejl om notiser (idag: nytt schema publicerat). Mejl är PÅ bara när EMAIL_NOTIFICATIONS_ENABLED=true OCH en avsändare och en
 * SMTP-server är inställda (SMTP_HOST, EMAIL_FROM, och oftast SMTP_USER + SMTP_PASSWORD). Annars händer ingenting. Se docs/DRIFT.md.
 * Vilken SMTP-server som används bestämmer du: ett vanligt mejlkonto, golfcentrets egen domän eller en mejltjänst.
 *
 * Flöde (som push): notify() skapar notiser i databasen. Strax efteråt hämtar deliverPendingEmails() de notiser som ska mejlas och inte
 * skickats, "tar" var och en (emailedAt sätts först, så två processer aldrig skickar samma) och skickar. Misslyckas utskicket släpps
 * notisen och försöks igen vid nästa schemalagda kontroll (inom 24 timmar). Mejladress och innehåll skrivs aldrig i loggar.
 */
export type EmailConfig = { host: string; port: number; secure: boolean; user: string | null; password: string | null; from: string };

export function emailConfig(env: Record<string, string | undefined> = process.env): EmailConfig | null {
  if (env.EMAIL_NOTIFICATIONS_ENABLED !== "true") return null;
  const host = (env.SMTP_HOST ?? "").trim();
  const from = (env.EMAIL_FROM ?? "").trim();
  const port = Number(env.SMTP_PORT ?? "587");
  if (!host || !isValidSender(from) || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const user = (env.SMTP_USER ?? "").trim() || null;
  const password = env.SMTP_PASSWORD ?? "";
  if (user && !password) return null; // ett användarnamn utan lösenord är ett fel i inställningarna
  return { host, port, secure: env.SMTP_SECURE === "true" || port === 465, user, password: user ? password : null, from };
}

/** Skickar ett mejl. Kastar fel om det inte gick. */
export type EmailSender = (to: string, message: EmailMessage) => Promise<void>;

const isLocalHost = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "::1";

export function smtpSender(config: EmailConfig): EmailSender {
  let transporter: import("nodemailer").Transporter | undefined;
  return async (to, message) => {
    if (!transporter) {
      const nodemailer = (await import("nodemailer")).default;
      transporter = nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        // Krypterad anslutning krävs alltid, utom mot den egna datorn (lokal provning).
        requireTLS: !config.secure && !isLocalHost(config.host),
        auth: config.user ? { user: config.user, pass: config.password ?? "" } : undefined,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      });
    }
    await transporter.sendMail({ from: config.from, to, subject: message.subject, text: message.text, html: message.html });
  };
}

/**
 * Mejlar väntande notiser. Returnerar hur många mejl som gick iväg, hur många som misslyckades och hur många som hoppades över
 * (inaktiv användare eller ingen adress). `appUrl` är systemets adress (APP_URL); länken går via /notiser/{id}.
 */
export async function deliverPendingEmails(
  db: PrismaClient,
  send: EmailSender,
  appUrl: string,
  now = new Date(),
  limit = 200,
): Promise<{ sent: number; failed: number; skipped: number }> {
  const since = new Date(now.getTime() - EMAIL_MAX_AGE_HOURS * 3_600_000);
  const pending = await db.notification.findMany({
    where: { emailedAt: null, type: { in: [...EMAIL_NOTIFICATION_TYPES] }, createdAt: { gte: since, lte: now } },
    select: { id: true, userId: true, title: true, body: true, user: { select: { email: true, isActive: true } } },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  const base = appUrl.replace(/\/+$/, "");
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const n of pending) {
    const claimed = await db.notification.updateMany({ where: { id: n.id, emailedAt: null }, data: { emailedAt: now } });
    if (claimed.count === 0) continue; // en annan process hann före
    if (!n.user.isActive || !n.user.email) {
      skipped++;
      continue;
    }
    const employee = await db.employee.findFirst({ where: { userId: n.userId }, select: { firstName: true } });
    const message = buildNotificationEmail({ firstName: employee?.firstName ?? null, title: n.title, body: n.body, url: `${base}/notiser/${encodeURIComponent(n.id)}` });
    try {
      await send(n.user.email, message);
      sent++;
    } catch {
      failed++;
      await db.notification.updateMany({ where: { id: n.id }, data: { emailedAt: null } }); // försöks igen vid nästa kontroll
    }
  }
  return { sent, failed, skipped };
}

let scheduled = false;

/** Anropas efter att notiser skapats: mejlar strax efteråt, i bakgrunden. Gör ingenting när mejl inte är påslaget (tester, lokal utveckling). */
export function scheduleEmailDelivery(delayMs = 1500): void {
  const config = emailConfig();
  if (!config || scheduled) return;
  scheduled = true;
  const timer = setTimeout(() => {
    scheduled = false;
    void (async () => {
      const { getDb } = await import("@/server/db");
      await deliverPendingEmails(getDb(), smtpSender(config), process.env.APP_URL ?? "http://localhost:3000");
    })().catch(() => undefined);
  }, delayMs);
  timer.unref?.();
}
