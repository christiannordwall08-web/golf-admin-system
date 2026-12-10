import { type NextRequest } from "next/server";
import { parsePeriodParams, periodParamsProblem } from "@/domain/report-period";
import { can } from "@/domain/roles";
import { getSessionUser, mustSetUpTwoFactor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { buildPeriodPdf, buildPeriodWorkbook, getClosingsForPeriod, logClosingExport } from "@/server/services/closing-export";
import { getStorage } from "@/server/storage/file-storage";

/**
 * Redovisningspaket för dagsavslut: ?vecka=2026-W49 | ?m=2026-11 | ?fran=…&till=…, och &format=pdf (sammanställning +
 * alla bilder) eller xlsx. Bara administratörer. Ingen cachelagring; varje hämtning loggas.
 */
export async function GET(request: NextRequest) {
  const session = await getSessionUser();
  if (!session) return new Response("Inte inloggad", { status: 401 });
  if (session.context === "ADMIN" && mustSetUpTwoFactor(session)) return new Response("Slå på tvåfaktor under Mitt konto först", { status: 403 });
  if (session.context !== "ADMIN" || !can(session.user.actingRole, "dailyclosing:read:all")) return new Response("Saknar behörighet", { status: 403 });
  const sp = request.nextUrl.searchParams;
  const params = { vecka: sp.get("vecka"), m: sp.get("m"), fran: sp.get("fran"), till: sp.get("till") };
  // En felskriven period får aldrig tyst bli innevarande månad: då kan fel underlag skickas till redovisningsfirman.
  const problem = periodParamsProblem(params);
  if (problem) return new Response(problem, { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const period = parsePeriodParams(params, new Date());
  const actor = { id: session.user.id, role: session.user.actingRole };
  const data = await getClosingsForPeriod(getDb(), actor, period);
  const xlsx = sp.get("format") === "xlsx";
  const body = xlsx ? buildPeriodWorkbook(data) : await buildPeriodPdf(data, getStorage());
  await logClosingExport(getDb(), actor, period, xlsx ? "XLSX" : "PDF", data.closings.length);
  return new Response(body as Uint8Array<ArrayBuffer>, {
    headers: {
      "Content-Type": xlsx ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf",
      "Content-Disposition": `attachment; filename="dagsavslut-${period.key}.${xlsx ? "xlsx" : "pdf"}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
