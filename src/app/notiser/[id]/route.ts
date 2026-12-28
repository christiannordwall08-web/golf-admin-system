import { redirect } from "next/navigation";
import { isNotificationOpenPath, isPathAllowedForContext } from "@/domain/roles";
import { getSessionUser, homeOf, mustSetUpTwoFactor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { openMyNotification } from "@/server/services/notifications";

/**
 * Öppnar en notis: markerar den som läst och går till dess (interna) länk. Bara den egna notisen kan öppnas.
 * Utloggad (t.ex. en pushnotis efter att sessionen gått ut): till inloggningen, och tillbaka hit efteråt.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSessionUser();
  if (!session) {
    const self = `/notiser/${id}`;
    redirect(isNotificationOpenPath(self) ? `/login?next=${encodeURIComponent(self)}` : "/login");
  }
  // En administratör som måste slå på tvåfaktor når bara Mitt konto (CLAUDE.md regel 3, two-factor-policy.ts).
  if (mustSetUpTwoFactor(session)) redirect("/admin/konto");
  const opened = await openMyNotification(getDb(), session.user.id, id);
  if (!opened) return new Response("Not found", { status: 404 });
  const home = homeOf(session);
  // Länken måste höra till den här inloggningen (en adminnotis öppnad i en anställdsession går till startsidan).
  const target = opened.linkPath && isPathAllowedForContext(session.context, opened.linkPath) ? opened.linkPath : `${home}/notiser`;
  redirect(target);
}
