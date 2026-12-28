import { routeSession, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { readWorkPhoto } from "@/modules/bollplockare/server/photo";
import { getStorage } from "@/server/storage/file-storage";

/**
 * Fotot på färdig yta för ett pass. Kräver inloggning, och bara Admin och den som tog bilden får se den. Svaret cachas inte av delade
 * cacher, och webbläsaren får inte tolka innehållet som något annat än en bild.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  // 401 utan inloggning, 403 för en adminsession som måste slå på tvåfaktor först.
  const { session, response } = await routeSession();
  if (response) return response;
  try {
    const photo = await readWorkPhoto(getDb(), getStorage(), toActor(session), (await params).id);
    return new Response(Buffer.from(photo.bytes), {
      headers: {
        "Content-Type": photo.mimeType,
        "Content-Disposition": `${new URL(request.url).searchParams.get("ladda") === "1" ? "attachment" : "inline"}; filename="${photo.filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return new Response("Not found", { status: 404 });
    throw e;
  }
}
