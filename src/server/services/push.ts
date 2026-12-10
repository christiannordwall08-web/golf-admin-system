import { z } from "zod";
import { PUSH_MAX_AGE_MINUTES, type PushPayload, deviceLabel, isAllowedPushEndpoint, isValidPushKeys, pushPayload } from "@/domain/push";
import { SESSION_IDLE_MS } from "@/server/auth/constants";
import { isAdminTwoFactorRequired } from "@/server/auth/two-factor-policy";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ValidationError } from "@/server/errors";
import { ROUTINE_NOTIFICATION_TYPES } from "./notifications";

/**
 * Pushnotiser: samma notiser som i appen, skickade till personens telefon eller dator. Push är PÅ bara när
 * WEB_PUSH_PUBLIC_KEY, WEB_PUSH_PRIVATE_KEY och WEB_PUSH_SUBJECT är satta (se docs/DRIFT.md). Utan dem händer ingenting.
 *
 * Flöde: notify() skapar notiser i databasen (i den ändrande transaktionen). Strax efteråt hämtar deliverPendingPush() de
 * notiser som inte skickats, "tar" var och en (pushedAt sätts först, så två processer aldrig skickar samma) och skickar.
 * Den schemalagda kontrollen kör samma sak, så en notis som missades vid en omstart skickas ändå (inom en timme).
 * Rutinhändelser (in- och utklockning) skickas aldrig som push.
 *
 * En prenumeration hör till inloggningen (sessionen) på enheten och raderas med den (utloggning, inaktivering, ny kod,
 * lösenordsbyte, utgången session). Push skickas bara till aktiva konton, via en giltig session som kontot fortfarande får
 * använda, och aldrig till en adminsession som saknar tvåfaktor när systemet kräver det.
 */
export type PushConfig = { publicKey: string; privateKey: string; subject: string };

export function pushConfig(): PushConfig | null {
  const publicKey = process.env.WEB_PUSH_PUBLIC_KEY ?? "";
  const privateKey = process.env.WEB_PUSH_PRIVATE_KEY ?? "";
  const subject = process.env.WEB_PUSH_SUBJECT ?? "";
  if (publicKey.length < 40 || privateKey.length < 20 || !/^(mailto:|https:\/\/)/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

/** Skickar ett meddelande till en prenumeration. Svarar med HTTP-status från push-tjänsten. */
export type PushSender = (sub: { endpoint: string; p256dh: string; auth: string }, payload: PushPayload) => Promise<{ statusCode: number }>;

export function webPushSender(config: PushConfig): PushSender {
  return async (sub, payload) => {
    const webpush = (await import("web-push")).default;
    try {
      const r = await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
        vapidDetails: config,
        TTL: PUSH_MAX_AGE_MINUTES * 60,
        urgency: "normal",
        timeout: 10_000,
      });
      return { statusCode: r.statusCode };
    } catch (e) {
      const statusCode = (e as { statusCode?: number }).statusCode;
      if (typeof statusCode === "number") return { statusCode };
      throw e;
    }
  };
}

const subscriptionSchema = z.object({
  endpoint: z.string().max(1000),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
});

/** Den inloggade: användaren och sessionen på den här enheten. */
export type PushOwner = { userId: string; sessionId: string };

/**
 * Sparar den inloggades prenumeration (en per enhet), kopplad till sessionen. Samma enhet som byter konto eller loggar in
 * på nytt flyttas till den nya inloggningen.
 */
export async function savePushSubscription(db: DbClient, owner: PushOwner, raw: unknown, userAgent?: string | null): Promise<void> {
  const parsed = subscriptionSchema.safeParse(raw);
  if (!parsed.success || !isAllowedPushEndpoint(parsed.data.endpoint) || !isValidPushKeys(parsed.data.keys)) {
    throw new ValidationError("Den här webbläsaren gav en ogiltig prenumeration. Försök igen eller använd en annan webbläsare.");
  }
  const { endpoint, keys } = parsed.data;
  const data = { userId: owner.userId, sessionId: owner.sessionId, p256dh: keys.p256dh, auth: keys.auth, label: deviceLabel(userAgent) };
  await db.pushSubscription.upsert({ where: { endpoint }, create: { endpoint, ...data }, update: data });
}

/** Tar bort den inloggades prenumeration (bara en egen kan tas bort). */
export async function removePushSubscription(db: DbClient, userId: string, endpoint: string): Promise<void> {
  await db.pushSubscription.deleteMany({ where: { userId, endpoint } });
}

export async function listMyPushDevices(db: DbClient, userId: string): Promise<{ id: string; label: string | null; createdAt: Date; endpoint: string }[]> {
  return db.pushSubscription.findMany({ where: { userId }, select: { id: true, label: true, createdAt: true, endpoint: true }, orderBy: { createdAt: "asc" } });
}

/** Prenumerationer som får ta emot push nu: aktivt konto, giltig session som kontot fortfarande får använda. */
export function deliverableSubscriptionWhere(userId: string, now: Date, requireAdmin2fa = isAdminTwoFactorRequired()) {
  const idleCutoff = new Date(now.getTime() - SESSION_IDLE_MS);
  return {
    userId,
    user: { isActive: true },
    session: {
      expiresAt: { gt: now },
      lastSeenAt: { gt: idleCutoff },
      OR: [
        // Adminsession: kontot är fortfarande administratör (och har tvåfaktor om systemet kräver det).
        { context: "ADMIN" as const, user: { role: "ADMIN" as const, ...(requireAdmin2fa ? { totpEnabledAt: { not: null } } : {}) } },
        // Anställdsession: personen har fortfarande en aktiv anställning.
        { context: "EMPLOYEE" as const, user: { employees: { some: { status: "ACTIVE" as const } } } },
      ],
    },
  };
}

/**
 * Skickar väntande notiser som push. Returnerar hur många meddelanden som gick fram och hur många döda prenumerationer som togs bort.
 * Notiser till användare utan prenumeration markeras ändå som hanterade, så att kön inte växer.
 */
export async function deliverPendingPush(db: PrismaClient, send: PushSender, now = new Date(), limit = 200): Promise<{ sent: number; removed: number; failed: number }> {
  const since = new Date(now.getTime() - PUSH_MAX_AGE_MINUTES * 60_000);
  const pending = await db.notification.findMany({
    where: { pushedAt: null, createdAt: { gte: since, lte: now }, type: { notIn: ROUTINE_NOTIFICATION_TYPES } },
    select: { id: true, userId: true, title: true, body: true },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  let sent = 0;
  let removed = 0;
  let failed = 0;
  for (const n of pending) {
    const claimed = await db.notification.updateMany({ where: { id: n.id, pushedAt: null }, data: { pushedAt: now } });
    if (claimed.count === 0) continue; // en annan process hann före
    const subs = await db.pushSubscription.findMany({ where: deliverableSubscriptionWhere(n.userId, now), select: { id: true, endpoint: true, p256dh: true, auth: true } });
    for (const s of subs) {
      try {
        const r = await send(s, pushPayload(n));
        if (r.statusCode === 404 || r.statusCode === 410) {
          await db.pushSubscription.deleteMany({ where: { id: s.id } }); // enheten har slutat ta emot
          removed++;
        } else if (r.statusCode >= 200 && r.statusCode < 300) {
          await db.pushSubscription.updateMany({ where: { id: s.id }, data: { lastSentAt: now } });
          sent++;
        } else failed++;
      } catch {
        failed++; // nätverksfel: notisen finns ändå i appen
      }
    }
  }
  return { sent, removed, failed };
}

let scheduled = false;

/**
 * Anropas efter att notiser skapats: skickar push strax efteråt (när transaktionen hunnit bli klar), i bakgrunden.
 * Gör ingenting när push inte är konfigurerat (t.ex. i tester och lokal utveckling).
 */
export function schedulePushDelivery(delayMs = 1500): void {
  const config = pushConfig();
  if (!config || scheduled) return;
  scheduled = true;
  const timer = setTimeout(() => {
    scheduled = false;
    void (async () => {
      const { getDb } = await import("@/server/db");
      await deliverPendingPush(getDb(), webPushSender(config));
    })().catch(() => undefined);
  }, delayMs);
  timer.unref?.();
}
