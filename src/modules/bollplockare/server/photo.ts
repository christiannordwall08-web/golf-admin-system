import { can } from "@/domain/roles";
import type { DbClient } from "@/server/db-client";
import { NotFoundError } from "@/server/errors";
import type { Actor } from "@/server/services/pay-rates";
import type { FileStorage } from "@/server/storage/file-storage";

/**
 * Fotot vid utcheckning. Aldrig en publik fil: bara Admin (som får läsa all arbetstid) och personen som tog bilden får se den.
 * Samma svar ("finns inte") oavsett om bilden saknas, är raderad eller tillhör någon annan, så att inget avslöjas.
 */
export async function readWorkPhoto(db: DbClient, storage: FileStorage, actor: Actor, entryId: string): Promise<{ bytes: Uint8Array; mimeType: string; filename: string }> {
  const session = await db.bollplockareSession.findUnique({
    where: { entryId },
    select: { photoKey: true, photoMime: true, photoDeletedAt: true, entry: { select: { workDate: true, employee: { select: { userId: true } } } } },
  });
  const allowed = can(actor.role, "worktime:read:all") || session?.entry.employee.userId === actor.id;
  if (!session || !allowed || !session.photoKey || session.photoDeletedAt) throw new NotFoundError("Bilden finns inte.");
  const bytes = await storage.get(session.photoKey).catch(() => {
    throw new NotFoundError("Bilden finns inte.");
  });
  return { bytes, mimeType: session.photoMime ?? "image/jpeg", filename: `rangen-${session.entry.workDate.toISOString().slice(0, 10)}.jpg` };
}
