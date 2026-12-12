import { NotFoundError } from "@/server/errors";
import { getSessionUser, mustSetUpTwoFactor, toActor, twoFactorRequiredResponse } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { buildClosingPdf } from "@/server/services/closing-export";
import { getStorage } from "@/server/storage/file-storage";

/** Ett dagsavslut som PDF (uppgifter + bild). Samma behörighet som bilden: Admin och den som skickade in. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser();
  if (!session) return new Response("Unauthorized", { status: 401 });
  if (mustSetUpTwoFactor(session)) return twoFactorRequiredResponse();
  try {
    const { pdf, filename } = await buildClosingPdf(getDb(), getStorage(), toActor(session), (await params).id);
    return new Response(Buffer.from(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return new Response("Not found", { status: 404 });
    throw e;
  }
}
