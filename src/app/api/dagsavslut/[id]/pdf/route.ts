import { NotFoundError } from "@/server/errors";
import { getSessionUser, routeSession, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { buildClosingPdf } from "@/server/services/closing-export";
import { getStorage } from "@/server/storage/file-storage";

/** Ett dagsavslut som PDF (uppgifter + bild). Samma behörighet som bilden: Admin och den som skickade in. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser();
  // Länken öppnas i en ny flik: utan inloggning (t.ex. utgången session) leds man till inloggningen i stället för en tom sida.
  if (!session) return Response.redirect(new URL(`/login?next=${encodeURIComponent(new URL(request.url).pathname)}`, request.url), 303);
  // En adminsession som måste slå på tvåfaktor först stoppas här (403), precis som i adminpanelen.
  const checked = await routeSession();
  if (checked.response) return checked.response;
  try {
    const { pdf, filename } = await buildClosingPdf(getDb(), getStorage(), toActor(checked.session), (await params).id);
    return new Response(pdf as Uint8Array<ArrayBuffer>, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return new Response("Dagsavslutet finns inte, eller så får du inte se det.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    throw e;
  }
}
