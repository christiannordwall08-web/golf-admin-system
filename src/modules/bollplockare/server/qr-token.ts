import { randomBytes, timingSafeEqual } from "node:crypto";
import { can } from "@/domain/roles";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError } from "@/server/errors";
import type { Actor } from "@/server/services/pay-rates";

/**
 * Nyckeln i QR-koden på skylten. En hemlig, slumpad text som alla bollplockare scannar för att checka in och ut. Koden säger inte VEM som
 * scannar (det gör inloggningen), bara att personen står vid skylten. Admin kan byta nyckeln när som helst: den gamla slutar gälla direkt.
 * Nyckeln skrivs aldrig i loggar.
 */
const newToken = () => randomBytes(18).toString("base64url"); // 24 tecken

/** Nyckeln, som skapas första gången den behövs. */
export async function ensureQrToken(db: PrismaClient): Promise<{ token: string; changedAt: Date | null }> {
  const row = await db.bollplockareSettings.findUnique({ where: { id: "default" }, select: { qrToken: true, qrTokenChangedAt: true } });
  if (row?.qrToken) return { token: row.qrToken, changedAt: row.qrTokenChangedAt };
  const token = newToken();
  const now = new Date();
  // Två samtidiga första anrop ska ge samma nyckel: raden skapas bara om den saknas, och nyckeln skrivs bara om den fortfarande är tom.
  try {
    await db.bollplockareSettings.create({ data: { id: "default", qrToken: token, qrTokenChangedAt: now } });
  } catch (e) {
    if ((e as { code?: string }).code !== "P2002") throw e; // någon annan hann skapa raden
  }
  await db.bollplockareSettings.updateMany({ where: { id: "default", qrToken: null }, data: { qrToken: token, qrTokenChangedAt: now } });
  const fresh = await db.bollplockareSettings.findUniqueOrThrow({ where: { id: "default" }, select: { qrToken: true, qrTokenChangedAt: true } });
  return { token: fresh.qrToken!, changedAt: fresh.qrTokenChangedAt };
}

/** Stämmer den scannade nyckeln med den giltiga? Jämförelsen tar lika lång tid oavsett var texterna skiljer sig. */
export async function verifyQrToken(db: DbClient, given: string): Promise<boolean> {
  if (typeof given !== "string" || given.length < 8 || given.length > 64) return false;
  const row = await db.bollplockareSettings.findUnique({ where: { id: "default" }, select: { qrToken: true } });
  if (!row?.qrToken) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(row.qrToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Admin byter nyckeln. Skylten måste skrivas ut på nytt, och den gamla koden slutar fungera. */
export async function rotateQrToken(db: PrismaClient, actor: Actor, now: Date = new Date()): Promise<{ changedAt: Date }> {
  if (!can(actor.role, "range:configure")) throw new ForbiddenError("Endast Admin får byta koden.");
  await db.$transaction(async (tx) => {
    await tx.bollplockareSettings.upsert({ where: { id: "default" }, create: { id: "default", qrToken: newToken(), qrTokenChangedAt: now, updatedById: actor.id }, update: { qrToken: newToken(), qrTokenChangedAt: now, updatedById: actor.id } });
    await writeAudit(tx, { actorId: actor.id, action: "BOLLPLOCKARE_QR_ROTATED", entityType: "BollplockareSettings", entityId: "default" });
  });
  return { changedAt: now };
}

/** Adressen som står i QR-koden. `origin` är sidans adress, till exempel https://golf.example.se. */
export function qrUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, "")}/bollplockare/checka/${token}`;
}
