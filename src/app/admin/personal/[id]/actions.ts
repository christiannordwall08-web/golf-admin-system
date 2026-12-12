"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { kronorToOre } from "@/domain/money";
import type { WorkCategory } from "@/domain/roles";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError, UnauthenticatedError, ValidationError } from "@/server/errors";
import type { PayMode } from "@/server/services/accounts";
import { addWorkplace, setAdminAccess, setEmploymentStatus, setInScheduleSuggestions, setPayType, setPayrollEmployeeNumber, updateEmployeeDetails } from "@/server/services/employee-admin";
import { changeHourlyRate } from "@/server/services/pay-rates";
import { adminResetTwoFactor } from "@/server/services/two-factor";

/** Server Actions för att hantera en befintlig person. Behörighet kontrolleras först, reglerna ligger i tjänsterna. */
export type ManageState = { ok?: string; error?: string };

const field = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");

async function run(
  permission: "employees:write" | "payrates:write",
  employeeId: string,
  work: (actor: ReturnType<typeof toActor>) => Promise<string>,
): Promise<ManageState> {
  try {
    const s = await requirePermission(permission);
    if (s.context !== "ADMIN") throw new UnauthenticatedError();
    const ok = await work(toActor(s));
    revalidatePath(`/admin/personal/${employeeId}`);
    revalidatePath("/admin/personal");
    return { ok };
  } catch (e) {
    if (e instanceof UnauthenticatedError) redirect("/login");
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

export async function changeRateAction(_prev: ManageState, formData: FormData): Promise<ManageState> {
  const id = field(formData, "employeeId");
  return run("payrates:write", id, async (actor) => {
    let ore: number;
    try {
      ore = kronorToOre(field(formData, "hourlyRateKr"));
    } catch {
      throw new ValidationError("Ange timlönen i kronor, till exempel 150 eller 150,50.");
    }
    if (ore <= 0 || ore > 200_000) throw new ValidationError("Timlönen måste vara mellan 1 och 2000 kr/h.");
    const from = field(formData, "effectiveFrom");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new ValidationError("Ange från vilket datum den nya timlönen gäller.");
    await changeHourlyRate(getDb(), actor, { employeeId: id, hourlyRateOre: ore, effectiveFrom: from, reason: field(formData, "reason").trim().slice(0, 200) || undefined });
    return "Timlönen är ändrad. Tid som redan är godkänd behåller den timlön som gällde när den godkändes. Tid som inte är godkänd än räknas med den nya timlönen från datumet.";
  });
}

export async function setPayrollNumberAction(_prev: ManageState, formData: FormData): Promise<ManageState> {
  const id = field(formData, "employeeId");
  return run("payrates:write", id, async (actor) => {
    const cleared = field(formData, "payrollEmployeeNumber").trim() === "";
    await setPayrollEmployeeNumber(getDb(), actor, id, field(formData, "payrollEmployeeNumber"));
    return cleared ? "Anställningsnumret är borttaget." : "Anställningsnumret är sparat.";
  });
}

export async function updateDetailsAction(_prev: ManageState, formData: FormData): Promise<ManageState> {
  const id = field(formData, "employeeId");
  return run("employees:write", id, async (actor) => {
    await updateEmployeeDetails(getDb(), actor, id, {
      firstName: field(formData, "firstName"),
      lastName: field(formData, "lastName"),
      email: field(formData, "email"),
      phone: field(formData, "phone"),
    });
    return "Uppgifterna är sparade. Ändras e-postadressen loggas personen ut och loggar in med den nya.";
  });
}

export async function setPayTypeAction(_prev: ManageState, formData: FormData): Promise<ManageState> {
  const id = field(formData, "employeeId");
  return run("payrates:write", id, async (actor) => {
    await setPayType(getDb(), actor, id, field(formData, "pay") as PayMode);
    return "Lönetypen är ändrad.";
  });
}

export async function setStatusAction(_prev: ManageState, formData: FormData): Promise<ManageState> {
  const id = field(formData, "employeeId");
  const status = field(formData, "status") === "INACTIVE" ? "INACTIVE" : "ACTIVE";
  return run("employees:write", id, async (actor) => {
    const r = await setEmploymentStatus(getDb(), actor, id, { status, endDate: field(formData, "endDate") });
    if (status === "ACTIVE") return "Anställningen är aktiv igen. Pass som redan lagts ut som lediga kommer inte tillbaka av sig själva.";
    const parts = [r.blockedNow ? "Anställningen är avslutad och kontot spärrat." : `Sista arbetsdag är ${field(formData, "endDate")}. Kontot fungerar till och med den dagen och spärras sedan.`, "All historik finns kvar."];
    const n = r.released + r.cancelled;
    if (n > 0) parts.push(`${n} kommande ${n === 1 ? "pass efter slutdatum släpptes" : "pass efter slutdatum släpptes"}: ${r.released} ${r.released === 1 ? "lades" : "lades"} ut som lediga pass, ${r.cancelled - r.released} ${r.cancelled - r.released === 1 ? "utkast ställdes" : "utkast ställdes"} in.`);
    if (r.futureShifts > 0) parts.push(`${r.futureShifts} kommande pass fram till slutdatum ligger kvar och behöver flyttas eller ställas in.`);
    return parts.join(" ");
  });
}

export async function setAdminAction(_prev: ManageState, formData: FormData): Promise<ManageState> {
  const id = field(formData, "employeeId");
  const makeAdmin = field(formData, "isAdmin") === "true";
  return run("employees:write", id, async (actor) => {
    await setAdminAccess(getDb(), actor, id, makeAdmin);
    return makeAdmin ? "Personen är nu administratör och har loggats ut för att få den nya behörigheten." : "Administratörsbehörigheten är borttagen.";
  });
}

export async function setSuggestionAction(_prev: ManageState, formData: FormData): Promise<ManageState> {
  const id = field(formData, "employeeId");
  const include = field(formData, "include") === "true";
  return run("employees:write", id, async (actor) => {
    await setInScheduleSuggestions(getDb(), actor, id, include);
    return include ? "Personen ingår nu i schemaförslag." : "Personen ingår inte längre i schemaförslag.";
  });
}

export async function addWorkplaceAction(_prev: ManageState, formData: FormData): Promise<ManageState> {
  const id = field(formData, "employeeId");
  const category = field(formData, "category") as WorkCategory;
  return run("employees:write", id, async (actor) => {
    await addWorkplace(getDb(), actor, id, category);
    return "Arbetsplatsen är tillagd. Personen väljer arbetsplats vid inloggning.";
  });
}

export async function resetTwoFactorAction(_prev: ManageState, formData: FormData): Promise<ManageState> {
  const id = field(formData, "employeeId");
  return run("employees:write", id, async (actor) => {
    const e = await getDb().employee.findUnique({ where: { id }, select: { userId: true } });
    if (!e?.userId) throw new ValidationError("Personen har inget konto.");
    await adminResetTwoFactor(getDb(), actor, e.userId);
    return "Tvåfaktorn är nollställd och personens inloggningar är avslutade. Personen kan sätta upp den på nytt efter nästa inloggning.";
  });
}
