import { z } from "zod";
import { type WorkCategory, can } from "@/domain/roles";
import { addDaysToDateString, dateStringToDbDate, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import { revokeAllUserSessions } from "@/server/auth/session-store";
import type { PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { resolveRateForDate } from "@/domain/pay-rates";
import { toRatePeriods } from "@/server/queries/mappers";
import type { PayMode } from "./accounts";
import { releaseShiftsForTimeOff } from "./open-shifts";
import { type Actor, changeHourlyRate } from "./pay-rates";

/**
 * Admins hantering av befintlig personal: uppgifter, lönetyp, anställningsstatus, administratörsbehörighet och fler arbetsplatser.
 * Allt kräver Admin, loggas i revisionslogg (fältnamn, aldrig personuppgifter) och avslutar pågående inloggningar när
 * behörighet eller inloggningsuppgifter ändras. Historik raderas aldrig: en avslutad anställning blir Inaktiv.
 */

const payOf = (e: { hourlyPaid: boolean; fixedSalary: boolean }): PayMode => (e.hourlyPaid ? "HOURLY" : e.fixedSalary ? "FIXED" : "NONE");

function requireAdmin(actor: Actor, permission: "employees:write" | "payrates:write" = "employees:write"): void {
  if (!can(actor.role, permission)) throw new ForbiddenError("Endast Admin får ändra personal.");
}

const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === "P2002";

// ---------------------------------------------------------------------------------------------------------------------
// Uppgifter
// ---------------------------------------------------------------------------------------------------------------------

const detailsSchema = z.object({
  firstName: z.string().trim().min(1, "Ange förnamn.").max(80),
  lastName: z.string().trim().min(1, "Ange efternamn.").max(80),
  email: z.union([z.literal(""), z.string().trim().toLowerCase().max(254).email("Ange en giltig e-postadress.")]),
  phone: z.string().trim().max(40).regex(/^[0-9+()\-\s]*$/, "Telefonnumret får bara innehålla siffror, +, -, parenteser och mellanslag."),
});

/**
 * Ändrar namn, e-post och telefon. Har personen flera anställningar (Golfshop och Bollplockare) ändras alla så att namnet
 * alltid är lika. E-postadressen är också inloggningen: ändras den avslutas pågående inloggningar.
 */
export async function updateEmployeeDetails(
  db: PrismaClient,
  actor: Actor,
  employeeId: string,
  raw: { firstName: string; lastName: string; email: string; phone: string },
): Promise<void> {
  requireAdmin(actor);
  const parsed = detailsSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Ogiltiga uppgifter.");
  const d = parsed.data;
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, userId: true, firstName: true, lastName: true, email: true, phone: true } });
  if (!e) throw new NotFoundError("Personen finns inte.");
  if (e.userId && !d.email) throw new ValidationError("Personen har en inloggning och behöver en e-postadress.");
  if (e.userId && d.email) {
    const clash = await db.user.findFirst({ where: { email: d.email, NOT: { id: e.userId } }, select: { id: true } });
    if (clash) throw new ValidationError("Det finns redan ett konto med den e-postadressen.");
  }

  try {
    await db.$transaction(async (tx) => {
      const ids = e.userId ? (await tx.employee.findMany({ where: { userId: e.userId }, select: { id: true } })).map((x) => x.id) : [e.id];
      await tx.employee.updateMany({ where: { id: { in: ids } }, data: { firstName: d.firstName, lastName: d.lastName, email: d.email || null, phone: d.phone || null } });
      let loginEmailChanged = false;
      if (e.userId && d.email) {
        const user = await tx.user.findUniqueOrThrow({ where: { id: e.userId }, select: { email: true } });
        if (user.email !== d.email) {
          await tx.user.update({ where: { id: e.userId }, data: { email: d.email } });
          await revokeAllUserSessions(tx, e.userId);
          loginEmailChanged = true;
        }
      }
      const changed = [
        d.firstName !== e.firstName && "firstName",
        d.lastName !== e.lastName && "lastName",
        (d.email || null) !== e.email && "email",
        (d.phone || null) !== e.phone && "phone",
      ].filter(Boolean) as string[];
      await writeAudit(tx, { actorId: actor.id, action: "EMPLOYEE_UPDATED", entityType: "Employee", entityId: e.id, metadata: { changed, loginEmailChanged } });
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ValidationError("Det finns redan ett konto med den e-postadressen.");
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Lönetyp
// ---------------------------------------------------------------------------------------------------------------------

/** Timlön, fast månadslön eller "ingår inte i timlön". Gäller den här anställningen. Lönehistoriken (timlöner) ändras aldrig. */
export async function setPayType(db: PrismaClient, actor: Actor, employeeId: string, pay: PayMode): Promise<void> {
  requireAdmin(actor, "payrates:write");
  const parsed = z.enum(["HOURLY", "FIXED", "NONE"]).safeParse(pay);
  if (!parsed.success) throw new ValidationError("Välj timlön, fast lön eller ingår inte i timlön.");
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, hourlyPaid: true, fixedSalary: true } });
  if (!e) throw new NotFoundError("Personen finns inte.");
  if (payOf(e) === parsed.data) return;
  // Lönetypen gäller hela historiken, så den kan inte ändras för någon som har godkänd tid i en låst månad (det skulle ändra lönen i efterhand).
  const lockedMonths = await db.monthlyPayrollReport.findMany({ where: { status: "LOCKED" }, select: { year: true, month: true } });
  for (const m of lockedMonths) {
    const from = `${m.year}-${String(m.month).padStart(2, "0")}-01`;
    const next = m.month === 12 ? `${m.year + 1}-01-01` : `${m.year}-${String(m.month + 1).padStart(2, "0")}-01`;
    const approved = await db.workTimeEntry.count({ where: { employeeId: e.id, status: { in: ["APPROVED", "CORRECTED"] }, workDate: { gte: dateStringToDbDate(from), lt: dateStringToDbDate(next) } } });
    if (approved > 0) throw new ValidationError(`Lönetypen kan inte ändras: ${from.slice(0, 7)} är låst och har godkänd tid för personen. Det skulle ändra lönen för den månaden i efterhand.`);
  }
  await db.$transaction(async (tx) => {
    await tx.employee.update({ where: { id: e.id }, data: { hourlyPaid: parsed.data === "HOURLY", fixedSalary: parsed.data === "FIXED" } });
    await writeAudit(tx, { actorId: actor.id, action: "PAY_TYPE_CHANGED", entityType: "Employee", entityId: e.id, before: { pay: payOf(e) }, after: { pay: parsed.data } });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Anställningsstatus
// ---------------------------------------------------------------------------------------------------------------------

/** Spärrar kontot (om personen inte är administratör och inte har annat aktivt arbete) och avslutar inloggningarna. */
async function blockAccountIfNoOtherWork(tx: PrismaClient | Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0], e: { id: string; userId: string | null; user: { role: string } | null }): Promise<void> {
  if (!e.userId || e.user?.role === "ADMIN") return;
  const stillActive = await tx.employee.count({ where: { userId: e.userId, status: "ACTIVE", NOT: { id: e.id } } });
  if (stillActive === 0) {
    await tx.user.update({ where: { id: e.userId }, data: { isActive: false } });
    await revokeAllUserSessions(tx as never, e.userId);
  }
}

/**
 * Avslutar eller återaktiverar en anställning. Inget raderas: personen och all historik finns kvar.
 *  - Slutdatum är sista arbetsdagen. Ligger det idag eller bakåt spärras kontot direkt. Ligger det framåt får personen arbeta
 *    till och med slutdatum och spärras först efter det (se `applyDueEmploymentEnds`).
 *  - Kommande pass EFTER slutdatum släpps som lediga pass (samma logik som vid godkänd ledighet): publicerade läggs ut, utkast ställs in.
 *  - Returnerar `released` (lediga pass som lades ut), `cancelled` (pass som ställdes in, inklusive utkast) och `futureShifts`
 *    (kommande pass som ligger kvar fram till slutdatum).
 */
export async function setEmploymentStatus(
  db: PrismaClient,
  actor: Actor,
  employeeId: string,
  input: { status: "ACTIVE" | "INACTIVE"; endDate?: string | null },
  now: Date = new Date(),
): Promise<{ futureShifts: number; released: number; cancelled: number; blockedNow: boolean }> {
  requireAdmin(actor);
  if (input.status !== "ACTIVE" && input.status !== "INACTIVE") throw new ValidationError("Ogiltig status.");
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, userId: true, status: true, user: { select: { role: true } } } });
  if (!e) throw new NotFoundError("Personen finns inte.");
  const today = stockholmDateOf(now);
  const endDate = input.endDate?.trim() || today;
  if (input.status === "INACTIVE" && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) throw new ValidationError("Ange slutdatum som ÅÅÅÅ-MM-DD.");
  if (input.status === "INACTIVE" && Number.isNaN(Date.parse(`${endDate}T12:00:00Z`))) throw new ValidationError("Slutdatumet finns inte i kalendern.");
  if (input.status === "INACTIVE" && e.userId === actor.id) throw new ValidationError("Du kan inte avsluta din egen anställning.");
  const blockedNow = input.status === "INACTIVE" && endDate <= today;

  let released = 0;
  let cancelled = 0;
  await db.$transaction(async (tx) => {
    await tx.employee.update({
      where: { id: e.id },
      data: input.status === "ACTIVE" ? { status: "ACTIVE", employmentEndDate: null } : { status: blockedNow ? "INACTIVE" : "ACTIVE", employmentEndDate: dateStringToDbDate(endDate) },
    });
    if (e.userId && input.status === "ACTIVE") await tx.user.update({ where: { id: e.userId }, data: { isActive: true } });
    if (blockedNow) await blockAccountIfNoOtherWork(tx, e);
    if (input.status === "INACTIVE") {
      const r = await releaseShiftsForTimeOff(tx, { employeeId: e.id, startDate: addDaysToDateString(endDate, 1), endDate: "2999-12-31", actorUserId: actor.id, now });
      released = r.released;
      cancelled = r.cancelled;
    }
    await writeAudit(tx, {
      actorId: actor.id,
      action: input.status === "INACTIVE" ? "EMPLOYMENT_ENDED" : "EMPLOYMENT_REACTIVATED",
      entityType: "Employee",
      entityId: e.id,
      before: { status: e.status },
      after: { status: input.status, ...(input.status === "INACTIVE" ? { endDate, blockedNow, releasedShifts: released, cancelledShifts: cancelled } : {}) },
    });
  });
  const futureShifts = input.status === "INACTIVE" ? await db.shift.count({ where: { assignedEmployeeId: e.id, startsAt: { gt: now }, cancelledAt: null, workStatus: { not: "CANCELLED" } } }) : 0;
  return { futureShifts, released, cancelled, blockedNow };
}

/**
 * Spärrar konton för anställningar vars slutdatum har passerat (dagen efter sista arbetsdagen). Idempotent och billig.
 * Körs när Admin eller personal öppnar tid- och översiktssidorna och bör även köras av den schemalagda kontrollen.
 */
export async function applyDueEmploymentEnds(db: PrismaClient, now: Date = new Date()): Promise<number> {
  const today = stockholmDateOf(now);
  const due = await db.employee.findMany({ where: { status: "ACTIVE", employmentEndDate: { lt: dateStringToDbDate(today) } }, select: { id: true, userId: true, user: { select: { role: true } } } });
  for (const e of due) {
    await db.$transaction(async (tx) => {
      await tx.employee.update({ where: { id: e.id }, data: { status: "INACTIVE" } });
      await blockAccountIfNoOtherWork(tx, e);
      await writeAudit(tx, { actorId: null, action: "EMPLOYMENT_ENDED", entityType: "Employee", entityId: e.id, before: { status: "ACTIVE" }, after: { status: "INACTIVE" }, metadata: { reason: "Slutdatum passerat" } });
    });
  }
  return due.length;
}

// ---------------------------------------------------------------------------------------------------------------------
// Administratörsbehörighet
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Gör en person till administratör, eller tar bort administratörsbehörigheten. Skydd: man kan inte ta bort sin egen behörighet,
 * och det måste alltid finnas minst en aktiv administratör. Personens inloggningar avslutas så att den nya behörigheten gäller direkt.
 */
export async function setAdminAccess(db: PrismaClient, actor: Actor, employeeId: string, isAdmin: boolean): Promise<void> {
  requireAdmin(actor);
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, userId: true } });
  if (!e) throw new NotFoundError("Personen finns inte.");
  if (!e.userId) throw new ValidationError("Personen har inget konto än.");
  const user = await db.user.findUniqueOrThrow({ where: { id: e.userId }, select: { id: true, role: true, employees: { select: { category: true } } } });
  if ((user.role === "ADMIN") === isAdmin) return;

  let role: "ADMIN" | WorkCategory = "ADMIN";
  if (!isAdmin) {
    if (user.id === actor.id) throw new ValidationError("Du kan inte ta bort din egen administratörsbehörighet.");
    const others = await db.user.count({ where: { role: "ADMIN", isActive: true, NOT: { id: user.id } } });
    if (others === 0) throw new ValidationError("Det måste finnas minst en administratör.");
    const categories = user.employees.map((x) => x.category);
    if (categories.length === 0) throw new ValidationError("Kontot saknar anställning och kan inte bli en vanlig anställd.");
    role = categories.includes("GOLFSHOP") ? "GOLFSHOP" : "BOLLPLOCKARE";
  }
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { role } });
    await revokeAllUserSessions(tx, user.id);
    await writeAudit(tx, { actorId: actor.id, action: "ADMIN_ACCESS_CHANGED", entityType: "User", entityId: user.id, before: { role: user.role }, after: { role } });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Fler arbetsplatser
// ---------------------------------------------------------------------------------------------------------------------

/** Lägger till en anställning på en annan arbetsplats för en person som redan har konto (samma namn, kontakt och lönetyp). */
export async function addWorkplace(db: PrismaClient, actor: Actor, employeeId: string, category: WorkCategory, now: Date = new Date()): Promise<{ employeeId: string }> {
  requireAdmin(actor);
  if (category !== "GOLFSHOP" && category !== "BOLLPLOCKARE") throw new ValidationError("Välj Golfshop eller Bollplockare.");
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, userId: true, firstName: true, lastName: true, email: true, phone: true, hourlyPaid: true, fixedSalary: true } });
  if (!e) throw new NotFoundError("Personen finns inte.");
  if (!e.userId) throw new ValidationError("Personen har inget konto än.");
  if (await db.employee.findFirst({ where: { userId: e.userId, category }, select: { id: true } })) {
    throw new ValidationError("Personen jobbar redan på den arbetsplatsen.");
  }
  const sourceRates = await db.payRate.findMany({ where: { employeeId: e.id } });
  const today = stockholmDateOf(now);
  const currentRate = e.hourlyPaid ? resolveRateForDate(toRatePeriods(sourceRates), today) : null;
  const created = await db.$transaction(async (tx) => {
    const created = await tx.employee.create({
      data: {
        userId: e.userId,
        firstName: e.firstName,
        lastName: e.lastName,
        category,
        email: e.email,
        phone: e.phone,
        hourlyPaid: e.hourlyPaid,
        fixedSalary: e.fixedSalary,
        employmentStartDate: dateStringToDbDate(stockholmDateOf(now)),
      },
    });
    await writeAudit(tx, { actorId: actor.id, action: "WORKPLACE_ADDED", entityType: "Employee", entityId: created.id, after: { category, fromEmployeeId: e.id } });
    return { employeeId: created.id };
  });
  // Den nuvarande timlönen följer med som utgångspunkt (annars saknas lön och månaden går inte att låsa). Admin kan ändra den per arbetsplats.
  if (currentRate) {
    await changeHourlyRate(db, actor, { employeeId: created.employeeId, hourlyRateOre: currentRate.hourlyRateOre, effectiveFrom: today, reason: "Kopierad från den andra arbetsplatsen" });
  }
  return created;
}

// ---------------------------------------------------------------------------------------------------------------------
// Schemaförslag
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Admin väljer vilka av golfshopens anställda som ingår i schemaförslag (juniorerna). Personen måste ha ett konto, så att önskemål och
 * notiser fungerar, och schemaförslag gäller bara golfshopen. Admin väljer alltid själv: ingen läggs till automatiskt.
 */
export async function setInScheduleSuggestions(db: PrismaClient, actor: Actor, employeeId: string, include: boolean): Promise<void> {
  requireAdmin(actor);
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, category: true, status: true, userId: true, inScheduleSuggestions: true } });
  if (!e) throw new NotFoundError("Personen finns inte.");
  if (e.inScheduleSuggestions === include) return;
  if (include) {
    if (e.status !== "ACTIVE") throw new ValidationError("Personen är inte aktiv.");
    if (!e.userId) throw new ValidationError("Personen har inget konto än. Skapa ett konto först, så att hen kan lämna önskemål.");
  }
  await db.$transaction(async (tx) => {
    await tx.employee.update({ where: { id: e.id }, data: { inScheduleSuggestions: include } });
    await writeAudit(tx, { actorId: actor.id, action: "SCHEDULE_SUGGESTION_MEMBERSHIP_CHANGED", entityType: "Employee", entityId: e.id, after: { included: include } });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Anställningsnummer i lönesystemet
// ---------------------------------------------------------------------------------------------------------------------

const payrollNumberSchema = z.union([z.literal(""), z.string().trim().regex(/^[A-Za-z0-9-]{1,20}$/, "Anställningsnumret får bara innehålla siffror, bokstäver och bindestreck (högst 20 tecken).")]);

/**
 * Sätter personens anställningsnummer i lönesystemet (för PAXml-exporten). Gäller alla personens anställningar, eftersom
 * lönesystemet har ett nummer per person. Tom sträng tar bort numret. Revisionsloggen får fältnamnet, inte numret.
 */
export async function setPayrollEmployeeNumber(db: PrismaClient, actor: Actor, employeeId: string, raw: string): Promise<void> {
  requireAdmin(actor, "payrates:write");
  const parsed = payrollNumberSchema.safeParse(raw.trim());
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Ogiltigt anställningsnummer.");
  const value = parsed.data || null;
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, userId: true } });
  if (!e) throw new NotFoundError("Personen finns inte.");
  await db.$transaction(async (tx) => {
    const ids = e.userId ? (await tx.employee.findMany({ where: { userId: e.userId }, select: { id: true } })).map((x) => x.id) : [e.id];
    await tx.employee.updateMany({ where: { id: { in: ids } }, data: { payrollEmployeeNumber: value } });
    await writeAudit(tx, { actorId: actor.id, action: "EMPLOYEE_UPDATED", entityType: "Employee", entityId: e.id, metadata: { changed: ["payrollEmployeeNumber"], cleared: value === null } });
  });
}
