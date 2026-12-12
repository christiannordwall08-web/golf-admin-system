import { NotFoundError } from "@/server/errors";
import { getSessionUser, mustSetUpTwoFactor, toActor, twoFactorRequiredResponse } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { readClosingImage } from "@/server/services/daily-closing";
import { getStorage } from "@/server/storage/file-storage";

/**
 * Dagsavslutets bild. Aldrig en publik fil: kräver inloggning, och bara Admin och den som skickade in bilden får se den.
 * Svaret cachas aldrig av delade cacher (private), och webbläsaren får inte tolka innehållet som något annat än en bild.
 * Bilden ändras aldrig efter uppladdning, så webbläsaren får behålla den (immutable) och ETag per id ger 304 vid omläsning.
 * Inloggning och behörighet kontrolleras alltid före svaret, även för 304.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser();
  if (!session) return new Response("Unauthorized", { status: 401 });
  if (mustSetUpTwoFactor(session)) return twoFactorRequiredResponse();
  try {
    const image = await readClosingImage(getDb(), getStorage(), toActor(session), (await params).id);
    const { id } = await params;
    const etag = `"dagsavslut-${id}"`;
    const cacheHeaders = { ETag: etag, "Cache-Control": "private, max-age=86400, immutable" };
    if ((request.headers.get("if-none-match") ?? "").split(",").some((v) => v.trim() === etag)) {
      return new Response(null, { status: 304, headers: cacheHeaders });
    }
    return new Response(Buffer.from(image.bytes), {
      headers: {
        "Content-Type": image.mimeType,
        "Content-Disposition": `${new URL(request.url).searchParams.get("ladda") === "1" ? "attachment" : "inline"}; filename="${image.filename}"`,
        ...cacheHeaders,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return new Response(e.message, { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    throw e;
  }
}
