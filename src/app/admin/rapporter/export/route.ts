import { type NextRequest } from "next/server";
import { monthParam, parseMonthParam, shiftMonth } from "@/domain/calendar";
import { can } from "@/domain/roles";
import { addDaysToDateString } from "@/domain/time";
import { listWorkEntries, workEntriesToCsv } from "@/modules/bollplockare/server/reports";
import { getSessionUser, mustSetUpTwoFactor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { buildReportWorkbook } from "@/server/services/monthly-report";
import { listPayrollAdjustments } from "@/server/services/payroll-adjustments";
import { exportLockedMonthPaxml } from "@/server/services/payroll-export";
import { AppError, ForbiddenError } from "@/server/errors";

/**
 * Löneunderlag som CSV, Excel (?format=xlsx) eller PAXml för lönesystemet (?format=paxml, bara låst månad): en rad per arbetspass, namn på varje rad.
 * Kräver adminsession och behörighet; ingen cachelagring. För en låst månad är beloppen de som frystes vid låsningen (se toRows i reports.ts).
 * Utan filter är filen hela månaden; med filter (status, grupp, person) står urvalet i filnamnet.
 */
export async function GET(request: NextRequest) {
  const session = await getSessionUser();
  if (!session) return new Response("Inte inloggad", { status: 401 });
  if (session.context === "ADMIN" && mustSetUpTwoFactor(session)) return new Response("Slå på tvåfaktor under Mitt konto först", { status: 403 });
  if (session.context !== "ADMIN" || !can(session.user.actingRole, "worktime:read:all")) return new Response("Saknar behörighet", { status: 403 });
  const sp = request.nextUrl.searchParams;
  const ym = parseMonthParam(sp.get("m") ?? undefined, new Date());
  const first = `${monthParam(ym)}-01`;
  const last = addDaysToDateString(`${monthParam(shiftMonth(ym, 1))}-01`, -1);
  if (sp.get("format") === "paxml") {
    const kod = sp.get("kod")?.toUpperCase();
    const result = await exportLockedMonthPaxml(getDb(), { id: session.user.id, role: session.user.actingRole }, {
      year: ym.year, month: ym.month, timeCode: kod && /^[A-ZÅÄÖ0-9_]{2,12}$/.test(kod) ? kod : undefined,
    }).catch((e: unknown) => (e instanceof AppError ? e : Promise.reject(e)));
    if (result instanceof AppError) return new Response(result.message, { status: result instanceof ForbiddenError ? 403 : 409 });
    if (!result.ok) {
      const message = result.reason === "NOT_LOCKED"
        ? "Lås månaden innan du exporterar till lönesystemet."
        : `Anställningsnummer i lönesystemet saknas för: ${result.names.join(", ")}. Fyll i dem under Personal.`;
      return new Response(message, { status: 409, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    return new Response(result.xml, {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Content-Disposition": `attachment; filename="loneunderlag-${monthParam(ym)}.xml"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  const statusParam = sp.get("status");
  const status = statusParam === "NEEDS_REVIEW" || statusParam === "PRELIMINARY" || statusParam === "APPROVED" ? statusParam : "ALL";
  const anstalld = sp.get("anstalld");
  const rows = await listWorkEntries(getDb(), { id: session.user.id, role: session.user.actingRole }, {
    from: first, to: last, status,
    employeeId: anstalld && /^[a-z0-9]{10,40}$/i.test(anstalld) ? anstalld : undefined,
    category: sp.get("kat") === "bollplockare" ? "BOLLPLOCKARE" : sp.get("kat") === "golfshop" ? "GOLFSHOP" : null,
  });
  const actor = { id: session.user.id, role: session.user.actingRole };
  // Ett filtrerat urval får det i filnamnet, så att det aldrig skickas vidare som ett fullständigt löneunderlag.
  const filterName = [
    anstalld ? "person" : null,
    sp.get("kat") === "bollplockare" ? "bollplockare" : sp.get("kat") === "golfshop" ? "golfshop" : null,
    status === "NEEDS_REVIEW" ? "kraver-granskning" : status === "PRELIMINARY" ? "ej-godkanda" : status === "APPROVED" ? "godkanda" : null,
  ].filter(Boolean);
  const fileBase = `loneunderlag-${monthParam(ym)}${filterName.length ? `-urval-${filterName.join("-")}` : ""}`;
  // Justeringar efter låsning följer med (bara när inget personfilter eller annat urval döljer dem: filtrera på person och grupp).
  const adjustments = (await listPayrollAdjustments(getDb(), actor, ym.year, ym.month)).filter((a) => (!anstalld || a.employeeId === anstalld) && (sp.get("kat") === "bollplockare" ? a.category === "BOLLPLOCKARE" : sp.get("kat") === "golfshop" ? a.category === "GOLFSHOP" : true));
  if (sp.get("format") === "xlsx") {
    return new Response(Buffer.from(buildReportWorkbook(rows, adjustments)), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${fileBase}.xlsx"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return new Response(workEntriesToCsv(rows, adjustments), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileBase}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
