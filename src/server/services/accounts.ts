import { randomInt } from "node:crypto";
import { z } from "zod";
import { kronorToOre } from "@/domain/money";
import { type WorkCategory, can } from "@/domain/roles";
import { dateStringToDbDate, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import { hashPassword } from "@/server/auth/password";
import { revokeAllUserSessions } from "@/server/auth/session-store";
import type { PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { revokeLoginSlips } from "./login-slips";
import { type Actor, changeHourlyRate } from "./pay-rates";

/**
 * Admin skapar konton för personal: för- och efternamn, e-postadress och en personlig kod som admin delar ut.
 * Koden visas EN gång (den lagras bara som Argon2id-hash) och används som lösenord i den vanliga inloggningen.
 * Ingen parallell inloggning finns: samma sessionshantering och samma kontroller som för alla andra.
 */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // utan 0/O/1/I för att undvika förväxling vid utdelning

/** Slumpad personlig kod, t.ex. "K7QF-M2XP-9WTD" (12 tecken ≈ 60 bitar). */
export function generatePersonalCode(): string {
  const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]);
  return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8, 12)].map((g) => g.join("")).join("-");
}

const WORKPLACE = z.enum(["GOLFSHOP", "BOLLPLOCKARE"], { error: "Välj Golfshop och/eller Bollplockare." });

export type PayMode = "HOURLY" | "FIXED" | "NONE";

/** Högsta rimliga timlön vid skapande (skydd mot felskrivning, t.ex. 15000 i stället för 150). */
const MAX_HOURLY_RATE_ORE = 200_000;

const personSchema = z
  .object({
    firstName: z.string().trim().min(1, "Ange förnamn.").max(80),
    lastName: z.string().trim().min(1, "Ange efternamn.").max(80),
    email: z.string().trim().toLowerCase().email("Ange en giltig e-postadress.").max(254),
    workplaces: z.array(WORKPLACE).max(2),
    isAdmin: z.boolean(),
    pay: z.enum(["HOURLY", "FIXED", "NONE"], { error: "Välj hur personen får lön." }),
    hourlyRateKr: z.string().trim().max(20).nullable(),
    receivesDailyClosings: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    if (new Set(v.workplaces).size !== v.workplaces.length) fail("Varje arbetsplats kan bara väljas en gång.");
    else if (!v.isAdmin && v.workplaces.length === 0) fail("Välj minst en arbetsplats (Golfshop och/eller Bollplockare).");
    else if (v.workplaces.length === 0 && v.pay !== "NONE") fail("En administratör utan arbetsplats har ingen lön i systemet.");
    else if (v.hourlyRateKr && v.pay !== "HOURLY") fail("Timlön kan bara anges när personen har timlön.");
    else if (v.receivesDailyClosings && !v.isAdmin) fail("Bara administratörer kan ta emot dagsavslut.");
  });

export type NewPersonInput = {
  firstName: string;
  lastName: string;
  email: string;
  /** Vilka arbetsplatser personen jobbar på. Tom lista är bara tillåten för en administratör som inte själv arbetar. */
  workplaces: readonly WorkCategory[];
  /** Administratör = styr över de anställda och ser alla löner. Standard: false. */
  isAdmin?: boolean;
  /** Timlön (standard), fast månadslön eller ingår inte i timlön (standard för administratörer). */
  pay?: PayMode;
  /** Startlön i kronor, t.ex. "150" eller "150,50". Tomt = "Lön saknas" tills Admin anger den. */
  hourlyRateKr?: string | null;
  /** Bara administratörer: får notis och bild när personalen skickar in ett dagsavslut. */
  receivesDailyClosings?: boolean;
};

/**
 * Admin skapar en person med inloggning: Golfshop, Bollplockare eller båda, och/eller administratör.
 * Alla administratörer får göra det (behörigheten `employees:write`). En personlig kod slumpas och visas EN gång.
 * Kontot och anställningarna skapas i en transaktion med revisionslogg (aldrig koden). Startlön sätts efteråt via
 * lönetjänsten så att den får vanlig lönehistorik.
 */
export async function createPersonAccount(
  db: PrismaClient,
  actor: Actor,
  raw: NewPersonInput,
  now: Date = new Date(),
): Promise<{ userId: string; employeeIds: string[]; code: string }> {
  if (!can(actor.role, "employees:write")) throw new ForbiddenError("Endast Admin får skapa konton.");
  const isAdmin = raw.isAdmin ?? false;
  const parsed = personSchema.safeParse({
    firstName: raw.firstName,
    lastName: raw.lastName,
    email: raw.email,
    workplaces: raw.workplaces,
    isAdmin,
    pay: raw.pay ?? (isAdmin ? "NONE" : "HOURLY"),
    hourlyRateKr: raw.hourlyRateKr?.trim() ? raw.hourlyRateKr.trim() : null,
    receivesDailyClosings: raw.receivesDailyClosings ?? false,
  });
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Ogiltiga uppgifter.");
  const d = parsed.data;

  let rateOre: number | null = null;
  if (d.hourlyRateKr) {
    try {
      rateOre = kronorToOre(d.hourlyRateKr);
    } catch {
      throw new ValidationError("Ange timlönen i kronor, till exempel 150 eller 150,50.");
    }
    if (rateOre <= 0 || rateOre > MAX_HOURLY_RATE_ORE) throw new ValidationError("Timlönen måste vara mellan 1 och 2000 kr/h.");
  }

  if (await db.user.findUnique({ where: { email: d.email }, select: { id: true } })) {
    throw new ValidationError("Det finns redan ett konto med den e-postadressen.");
  }

  const code = generatePersonalCode();
  const passwordHash = await hashPassword(code);
  const today = stockholmDateOf(now);
  const role = d.isAdmin ? "ADMIN" : d.workplaces.includes("GOLFSHOP") ? "GOLFSHOP" : "BOLLPLOCKARE";

  let created: { userId: string; employeeIds: string[] };
  try {
    created = await db.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: d.email,
          passwordHash,
          role,
          // Visningsnamn bara för ett konto utan anställning. Personalens namn kommer alltid från personalregistret.
          name: d.workplaces.length === 0 ? `${d.firstName} ${d.lastName}` : null,
          receivesDailyClosings: d.isAdmin && d.receivesDailyClosings,
        },
      });
      const employeeIds: string[] = [];
      for (const category of d.workplaces) {
        const employee = await tx.employee.create({
          data: {
            userId: user.id,
            firstName: d.firstName,
            lastName: d.lastName,
            category,
            email: d.email,
            employmentStartDate: dateStringToDbDate(today),
            hourlyPaid: d.pay === "HOURLY",
            fixedSalary: d.pay === "FIXED",
          },
        });
        employeeIds.push(employee.id);
        await writeAudit(tx, { actorId: actor.id, action: "EMPLOYEE_ACCOUNT_CREATED", entityType: "Employee", entityId: employee.id, after: { category, pay: d.pay, isAdmin: d.isAdmin } });
      }
      if (d.isAdmin) {
        await writeAudit(tx, { actorId: actor.id, action: "ADMIN_ACCOUNT_CREATED", entityType: "User", entityId: user.id, after: { workplaces: d.workplaces } });
      }
      return { userId: user.id, employeeIds };
    });
  } catch (e) {
    // Två admins som skapar samma e-postadress samtidigt: databasens unika index avgör.
    if ((e as { code?: string }).code === "P2002") throw new ValidationError("Det finns redan ett konto med den e-postadressen.");
    throw e;
  }

  if (rateOre !== null) {
    for (const employeeId of created.employeeIds) {
      await changeHourlyRate(db, actor, { employeeId, hourlyRateOre: rateOre, effectiveFrom: today, reason: "Startlön när kontot skapades" });
    }
  }
  return { ...created, code };
}

/** Skapar ett konto för en anställd på en arbetsplats (timlön, utan startlön). Se `createPersonAccount` för fler val. */
export async function createEmployeeAccount(
  db: PrismaClient,
  actor: Actor,
  raw: { firstName: string; lastName: string; email: string; category: WorkCategory },
): Promise<{ employeeId: string; userId: string; code: string }> {
  const r = await createPersonAccount(db, actor, { firstName: raw.firstName, lastName: raw.lastName, email: raw.email, workplaces: [raw.category] });
  return { employeeId: r.employeeIds[0], userId: r.userId, code: r.code };
}

/** Ny personlig kod (om den glömts eller röjts). Alla pågående inloggningar för kontot avslutas. */
export async function resetPersonalCode(db: PrismaClient, actor: Actor, employeeId: string): Promise<{ code: string }> {
  if (!can(actor.role, "employees:write")) throw new ForbiddenError("Endast Admin får ändra konton.");
  const e = await db.employee.findUnique({ where: { id: employeeId }, select: { userId: true } });
  if (!e) throw new NotFoundError("Personen finns inte.");
  if (!e.userId) throw new ValidationError("Personen har inget konto än.");
  const code = generatePersonalCode();
  const passwordHash = await hashPassword(code);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: e.userId! }, data: { passwordHash, failedLoginCount: 0, lockedUntil: null } });
    await revokeAllUserSessions(tx, e.userId!);
    await revokeLoginSlips(tx, e.userId!);
    await writeAudit(tx, { actorId: actor.id, action: "PERSONAL_CODE_RESET", entityType: "Employee", entityId: employeeId });
  });
  return { code };
}
