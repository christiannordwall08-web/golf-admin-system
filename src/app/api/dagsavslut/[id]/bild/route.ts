import { NotFoundError } from "@/server/errors";
import { getSessionUser, routeSession, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { readClosingImage } from "@/server/services/daily-closing";
import { getStorage } from "@/server/storage/file-storage";

/**
 * Dagsavslutets bild. Aldrig en publik fil: kräver inloggning, och bara Admin och den som skickade in bilden får se den.
 * Svaret cachas inte av delade cacher, och webbläsaren får inte tolka innehållet som något annat än en bild.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser();
  // Länken öppnas i en ny flik: utan inloggning (t.ex. utgången session) leds man till inloggningen i stället för en tom sida.
  if (!session) return Response.redirect(new URL(`/login?next=${encodeURIComponent(new URL(request.url).pathname)}`, request.url), 303);
  // En adminsession som måste slå på tvåfaktor först stoppas här (403), precis som i adminpanelen.
  const checked = await routeSession();
  if (checked.response) return checked.response;
  try {
    const image = await readClosingImage(getDb(), getStorage(), toActor(checked.session), (await params).id);
    return new Response(image.bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "Content-Type": image.mimeType,
        "Content-Disposition": `${new URL(request.url).searchParams.get("ladda") === "1" ? "attachment" : "inline"}; filename="${image.filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return new Response("Bilden finns inte, eller så får du inte se den.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    throw e;
  }
}
