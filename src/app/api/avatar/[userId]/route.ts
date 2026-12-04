import { getSessionUser } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { readAvatar } from "@/server/services/profile";
import { getStorage } from "@/server/storage/file-storage";

/** Profilbild. Bara för inloggade. Adressen har en version (?v=), så bilden får cachas privat tills den byts. */
export async function GET(_request: Request, { params }: { params: Promise<{ userId: string }> }) {
  const session = await getSessionUser();
  if (!session) return new Response("Unauthorized", { status: 401 });
  const avatar = await readAvatar(getDb(), getStorage(), (await params).userId);
  if (!avatar) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(avatar.bytes), {
    headers: {
      "Content-Type": avatar.mime,
      "Cache-Control": "private, max-age=604800",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
