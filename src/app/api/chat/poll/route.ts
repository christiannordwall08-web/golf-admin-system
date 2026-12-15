import { getSessionUser } from "@/server/auth/current-user";
import { chatViewer } from "@/server/chat-viewer";
import { getDb } from "@/server/db";
import { chatPollSignature } from "@/server/services/chat";

/** Chattens kontroll av nytt innehåll: ett litet fingeravtryck, inga meddelanden. Bara för inloggade, avgränsat till den egna synen. */
export async function GET(request: Request) {
  const session = await getSessionUser();
  if (!session) return new Response("Unauthorized", { status: 401, headers: { "Cache-Control": "no-store" } });
  const k = new URL(request.url).searchParams.get("k") ?? undefined;
  const sig = await chatPollSignature(getDb(), chatViewer(session), k?.slice(0, 100));
  return Response.json({ sig }, { headers: { "Cache-Control": "no-store" } });
}
