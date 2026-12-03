import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clockIn, clockOut } from "@/modules/bollplockare/server/clock";
import { ensureQrToken } from "@/modules/bollplockare/server/qr-token";
import type { PrismaClient } from "@/server/db-client";
import type { Actor } from "@/server/services/pay-rates";
import { LocalFileStorage } from "@/server/storage/file-storage";

/** Ett minimalt men giltigt JPEG-foto (med EXIF som ska tas bort) för tester. */
export const PHOTO = Uint8Array.from([
  0xff, 0xd8,
  0xff, 0xe0, 0x00, 0x07, 0x4a, 0x46, 0x49, 0x46, 0x00,
  0xff, 0xe1, 0x00, 0x0c, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x47, 0x50, 0x53, 0x31,
  0xff, 0xdb, 0x00, 0x05, 0x00, 0x01, 0x02,
  0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
  0x12, 0x34,
  0xff, 0xd9,
]);

/**
 * Hjälp för tester av QR-incheckning: en egen filförvaring, den giltiga koden och korta anrop för in- och utcheckning.
 * Utcheckningen skriver bollplockarens namn (hämtat ur databasen) som intyg och bifogar ett foto, om inget annat sägs.
 */
export function qrKit(db: PrismaClient) {
  const storage = new LocalFileStorage(mkdtempSync(join(tmpdir(), "golf-qr-")));
  const token = async () => (await ensureQrToken(db)).token;
  const nameOf = async (actor: Actor) => {
    const e = await db.employee.findFirstOrThrow({ where: { userId: actor.id, category: "BOLLPLOCKARE" }, select: { firstName: true, lastName: true } });
    return `${e.firstName} ${e.lastName}`.trim();
  };
  return {
    storage,
    token,
    in: async (actor: Actor, now: Date, over: { token?: string } = {}) => clockIn(db, actor, { token: over.token ?? (await token()), now }),
    out: async (actor: Actor, now: Date, over: { token?: string; name?: string; photo?: Uint8Array | null; skipPhoto?: boolean } = {}) =>
      clockOut(db, storage, actor, {
        token: over.token ?? (await token()),
        attestedName: over.name ?? (await nameOf(actor)),
        photo: over.photo === undefined && !over.skipPhoto ? PHOTO : over.photo,
        skipPhoto: over.skipPhoto,
        now,
      }),
  };
}
