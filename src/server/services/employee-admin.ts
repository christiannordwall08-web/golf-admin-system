import { z } from "zod";
import { type WorkCategory, can } from "@/domain/roles";
import { dateStringToDbDate, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import { revokeAllUserSessions } from "@/server/auth/session-store";
import type { PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { resolveRateForDate } from "@/domain/pay-rates";
import { toRatePeriods } from "@/server/queries/mappers";
import type { PayMode } from "./accounts";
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
  await db.$transaction(async (tx) => {
    await tx.employee.update({ where: { id: e.id }, data: { hourlyPaid: parsed.data === "HOURLY", fixedSalary: parsed.data === "FIXED" } });
    await writeAudit(tx, { actorId: actor.id, action: "PAY_TYPE_CHANGED", entityType: "Employee", entityId: e.id, before: { pay: payOf(e) }, after: { pay: parsed.data } });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Anställningsstatus
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Avslutar eller återaktiverar en anställning. Inget raderas: personen och all historik finns kvar, men en avslutad anställning kan
 * inte logga in. Har personen inget annat aktivt arbete och inte är administratör spärras kontot och alla inloggningar avslutas.
 * Sista dag får vara idag eller tidigare (avslutet gäller direkt). Returnerar antalet kommande pass som ligger kvar och behöver
 * flyttas i schemat, och om kontot spärrades.
 */
export async function setEmploymentStatus(
  db: PrismaClient,
  actor: Actor,
  employeeId: string,
  input: { status: "ACTIVE" | "INACTIVE"; endDate?: string | null },
  now: Date = new Date(),
): Promise<{ futureShifts: number; accountLocked: boolean }> {
  requireAdmin(actor);
  if (input.status !== "ACTIVE" && input.status !== "INACTIVE") throw new ValidationError("Ogiltig status.");
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, userId: true, status: true, user: { select: { role: true } } } });
  if (!e) throw new NotFoundError("Personen finns inte.");
  const today = stockholmDateOf(now);
  const endDate = input.endDate?.trim() || today;
  if (input.status === "INACTIVE" && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) throw new ValidationError("Ange slutdatum som ÅÅÅÅ-MM-DD.");
  if (input.status === "INACTIVE" && e.userId === actor.id) throw new ValidationError("Du kan inte avsluta din egen anställning.");
  // Avslutet gäller direkt (status och spärrat konto), så ett datum i framtiden skulle spärra personen före sin sista dag.
  if (input.status === "INACTIVE" && endDate > today) {
    throw new ValidationError("Sista dag kan inte vara i framtiden. Avsluta anställningen på personens sista dag eller senare, eftersom kontot spärras direkt.");
  }

  const accountLocked = await db.$transaction(async (tx) => {
    let locked = false;
    await tx.employee.update({
      where: { id: e.id },
      data: input.status === "INACTIVE" ? { status: "INACTIVE", employmentEndDate: dateStringToDbDate(endDate) } : { status: "ACTIVE", employmentEndDate: null },
    });
    if (e.userId) {
      if (input.status === "ACTIVE") {
        await tx.user.update({ where: { id: e.userId }, data: { isActive: true } });
      } else if (e.user?.role !== "ADMIN") {
        const stillActive = await tx.employee.count({ where: { userId: e.userId, status: "ACTIVE", NOT: { id: e.id } } });
        if (stillActive === 0) {
          await tx.user.update({ where: { id: e.userId }, data: { isActive: false } });
          await revokeAllUserSessions(tx, e.userId);
          locked = true;
        }
      }
    }
    await writeAudit(tx, {
      actorId: actor.id,
      action: input.status === "INACTIVE" ? "EMPLOYMENT_ENDED" : "EMPLOYMENT_REACTIVATED",
      entityType: "Employee",
      entityId: e.id,
      before: { status: e.status },
      after: { status: input.status, ...(input.status === "INACTIVE" ? { endDate } : {}) },
    });
    return locked;
  });
  const futureShifts = input.status === "INACTIVE" ? await db.shift.count({ where: { assignedEmployeeId: e.id, startsAt: { gt: now }, cancelledAt: null } }) : 0;
  return { futureShifts, accountLocked };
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
