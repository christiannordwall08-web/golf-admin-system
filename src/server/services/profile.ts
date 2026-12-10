import { randomBytes } from "node:crypto";
import { z } from "zod";
import { detectImage } from "@/domain/daily-closing";
import { stripImageMetadata } from "@/domain/image-metadata";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { NotFoundError, ValidationError } from "@/server/errors";
import type { FileStorage } from "@/server/storage/file-storage";

/**
 * Den inloggades egen profil: profilbild och kontaktuppgifter. Allt avgränsas med userId från sessionen.
 * Namn och inloggnings-e-post ändras bara av Admin (de styr inloggning och personalregister). Bilden skalas ned i webbläsaren
 * innan den skickas, och servern tar ALLTID bort bildens metadata (EXIF med t.ex. var den togs, XMP, ICC, kommentarer) innan
 * den sparas krypterad, oavsett vad klienten skickat (CLAUDE.md regel 14: ingen platsinformation, många är minderåriga).
 */
export const MAX_AVATAR_BYTES = 3 * 1024 * 1024;

export type MyProfile = {
  userId: string;
  hasEmployee: boolean;
  avatarUrl: string | null;
  phone: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
};

/** Adress till en profilbild. Versionen gör att webbläsaren kan cacha bilden tills den byts. */
export function avatarUrl(user: { id: string; avatarKey: string | null; avatarUpdatedAt: Date | null }): string | null {
  return user.avatarKey ? `/api/avatar/${encodeURIComponent(user.id)}?v=${user.avatarUpdatedAt?.getTime() ?? 0}` : null;
}

/** Bara bildadressen (för sidhuvudet). */
export async function getAvatarUrl(db: DbClient, userId: string): Promise<string | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, avatarKey: true, avatarUpdatedAt: true } });
  return user ? avatarUrl(user) : null;
}

export async function getMyProfile(db: DbClient, userId: string): Promise<MyProfile> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, avatarKey: true, avatarUpdatedAt: true } });
  if (!user) throw new NotFoundError("Kontot finns inte.");
  const e = await db.employee.findFirst({ where: { userId }, select: { phone: true, emergencyContactName: true, emergencyContactPhone: true }, orderBy: { createdAt: "asc" } });
  return {
    userId,
    hasEmployee: Boolean(e),
    avatarUrl: avatarUrl(user),
    phone: e?.phone ?? "",
    emergencyContactName: e?.emergencyContactName ?? "",
    emergencyContactPhone: e?.emergencyContactPhone ?? "",
  };
}

const phone = z.string().trim().max(40).regex(/^[0-9+()\-\s]*$/, "Telefonnumret får bara innehålla siffror, +, -, parenteser och mellanslag.");
const contactSchema = z.object({
  phone,
  emergencyContactName: z.string().trim().max(100, "Namnet får vara högst 100 tecken."),
  emergencyContactPhone: phone,
});

/** Sparar egna kontaktuppgifter på alla personens anställningar. Loggen säger vilka fält som ändrats, inte värdena. */
export async function updateMyContact(db: PrismaClient, userId: string, raw: unknown): Promise<void> {
  const parsed = contactSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Kontrollera uppgifterna.");
  const d = parsed.data;
  if (Boolean(d.emergencyContactName) !== Boolean(d.emergencyContactPhone)) throw new ValidationError("Fyll i både namn och telefon för anhörig, eller lämna båda tomma.");
  const rows = await db.employee.findMany({ where: { userId }, select: { id: true, phone: true, emergencyContactName: true, emergencyContactPhone: true } });
  if (rows.length === 0) throw new ValidationError("Kontaktuppgifter finns bara för personal.");
  const before = rows[0];
  const next = { phone: d.phone || null, emergencyContactName: d.emergencyContactName || null, emergencyContactPhone: d.emergencyContactPhone || null };
  const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => before[k] !== next[k]);
  if (changed.length === 0) return;
  await db.$transaction(async (tx) => {
    await tx.employee.updateMany({ where: { userId }, data: next });
    await writeAudit(tx, { actorId: userId, action: "OWN_CONTACT_UPDATED", entityType: "User", entityId: userId, metadata: { changed } });
  });
}

/** Byter egen profilbild. Den gamla filen tas bort först när den nya är sparad. */
export async function setMyAvatar(db: PrismaClient, storage: FileStorage, userId: string, bytes: Uint8Array, now = new Date()): Promise<string> {
  if (bytes.length === 0) throw new ValidationError("Välj en bild.");
  if (bytes.length > MAX_AVATAR_BYTES) throw new ValidationError("Bilden är för stor (högst 3 MB).");
  if (!detectImage(bytes)) throw new ValidationError("Bilden måste vara JPEG, PNG eller WebP.");
  const clean = stripImageMetadata(bytes);
  if (!clean) throw new ValidationError("Bilden kunde inte läsas. Prova en annan bild.");
  const kind = clean.kind;
  if (!/^[A-Za-z0-9_-]+$/.test(userId)) throw new ValidationError("Ogiltigt konto.");
  const user = await db.user.findUnique({ where: { id: userId }, select: { avatarKey: true } });
  if (!user) throw new NotFoundError("Kontot finns inte.");
  const key = `avatars/${userId}/${randomBytes(8).toString("hex")}.${kind.ext}`;
  await storage.put(key, clean.bytes);
  try {
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { avatarKey: key, avatarUpdatedAt: now } });
      await writeAudit(tx, { actorId: userId, action: "AVATAR_CHANGED", entityType: "User", entityId: userId, metadata: { sizeBytes: clean.bytes.length, mime: kind.mime } });
    });
  } catch (e) {
    await storage.delete(key).catch(() => undefined);
    throw e;
  }
  if (user.avatarKey) await storage.delete(user.avatarKey).catch(() => undefined);
  return key;
}

export async function removeMyAvatar(db: PrismaClient, storage: FileStorage, userId: string): Promise<void> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { avatarKey: true } });
  if (!user?.avatarKey) return;
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { avatarKey: null, avatarUpdatedAt: null } });
    await writeAudit(tx, { actorId: userId, action: "AVATAR_REMOVED", entityType: "User", entityId: userId });
  });
  await storage.delete(user.avatarKey).catch(() => undefined);
}

/** Läser en profilbild. Alla inloggade får se kollegornas bilder (de visas i chatt och schema). */
export async function readAvatar(db: DbClient, storage: FileStorage, userId: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { avatarKey: true, isActive: true } });
  if (!user?.avatarKey || !user.isActive) return null;
  const bytes = await storage.get(user.avatarKey).catch(() => null);
  if (!bytes) return null;
  const kind = detectImage(bytes);
  return kind ? { bytes, mime: kind.mime } : null;
}
