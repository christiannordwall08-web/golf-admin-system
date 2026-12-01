import { type WorkCategory, can } from "@/domain/roles";
import { dateStringToDbDate, dbDateToString, stockholmYearMonth } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import type { Actor } from "./pay-rates";

/**
 * Önskemål och tillgänglighet inför en månad. Personalen markerar dagar de inte kan jobba och dagar de gärna jobbar, och kan ange hur många
 * pass de vill ha. Det ändrar inga pass av sig själv: Admin ser det vid schemaläggning och schemaförslaget (src/server/services/schedule-suggest.ts)
 * tar hänsyn till det. Man kan ändra sina önskemål tills månaden är slut.
 */
export type MyAvailability = {
  year: number;
  month: number;
  cannot: string[];
  prefer: string[];
  wantedShifts: number | null;
  note: string;
  submittedAt: Date | null;
};

export type AvailabilityInput = { category: WorkCategory; year: number; month: number; cannot: readonly string[]; prefer: readonly string[]; wantedShifts?: number | null; note?: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ymPrefix = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}-`;

async function myEmployee(db: DbClient, actor: Actor, category: WorkCategory) {
  if (!can(actor.role, "availability:submit")) throw new ForbiddenError();
  const e = await db.employee.findFirst({ where: { userId: actor.id, category, status: "ACTIVE" }, select: { id: true, firstName: true, lastName: true } });
  if (!e) throw new ForbiddenError("Du har ingen aktiv anställning i den här gruppen.");
  return e;
}

export async function getMyAvailability(db: DbClient, actor: Actor, category: WorkCategory, year: number, month: number): Promise<MyAvailability> {
  const me = await myEmployee(db, actor, category);
  const row = await db.availabilitySubmission.findUnique({ where: { employeeId_year_month: { employeeId: me.id, year, month } } });
  return {
    year,
    month,
    cannot: (row?.cannotDates ?? []).map(dbDateToString).sort(),
    prefer: (row?.preferDates ?? []).map(dbDateToString).sort(),
    wantedShifts: row?.wantedShifts ?? null,
    note: row?.note ?? "",
    submittedAt: row?.submittedAt ?? null,
  };
}

export async function saveMyAvailability(db: PrismaClient, actor: Actor, input: AvailabilityInput, now: Date = new Date()): Promise<MyAvailability> {
  const me = await myEmployee(db, actor, input.category);
  const { year, month } = input;
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) throw new ValidationError("Ogiltig månad.");
  const cur = stockholmYearMonth(now);
  if (year * 12 + month < cur.year * 12 + cur.month) throw new ValidationError("Den månaden är redan slut.");
  const prefix = ymPrefix(year, month);
  const clean = (list: readonly string[]) => {
    const out = new Set<string>();
    for (const d of list) {
      if (!DATE.test(d) || !d.startsWith(prefix) || Number.isNaN(Date.parse(d))) throw new ValidationError("En dag ligger inte i den valda månaden.");
      out.add(d);
    }
    return [...out].sort();
  };
  const cannot = clean(input.cannot);
  const prefer = clean(input.prefer).filter((d) => !cannot.includes(d)); // "kan inte" går före "vill gärna"
  const wanted = input.wantedShifts ?? null;
  if (wanted !== null && (!Number.isInteger(wanted) || wanted < 0 || wanted > 31)) throw new ValidationError("Antal pass ska vara ett tal mellan 0 och 31.");
  const note = (input.note ?? "").trim();
  if (note.length > 300) throw new ValidationError("Kommentaren får vara högst 300 tecken.");

  const data = { cannotDates: cannot.map(dateStringToDbDate), preferDates: prefer.map(dateStringToDbDate), wantedShifts: wanted, note: note || null };
  const row = await db.$transaction(async (tx) => {
    const r = await tx.availabilitySubmission.upsert({
      where: { employeeId_year_month: { employeeId: me.id, year, month } },
      create: { employeeId: me.id, year, month, ...data, submittedAt: now },
      update: { ...data, submittedAt: now },
    });
    await writeAudit(tx, { actorId: actor.id, action: "AVAILABILITY_SUBMITTED", entityType: "AvailabilitySubmission", entityId: r.id, after: { year, month, cannot: cannot.length, prefer: prefer.length, wantedShifts: wanted } });
    return r;
  });
  return { year, month, cannot, prefer, wantedShifts: row.wantedShifts, note, submittedAt: row.submittedAt };
}

export type AvailabilityRow = { employeeId: string; name: string; submitted: boolean; cannot: string[]; prefer: string[]; wantedShifts: number | null; note: string; submittedAt: Date | null };

/** Admin: alla aktiva i gruppen och vad de lämnat in för månaden (även de som inte lämnat något). */
export async function getAvailabilityForAdmin(db: DbClient, actor: Actor, input: { category: WorkCategory; year: number; month: number }): Promise<AvailabilityRow[]> {
  if (!can(actor.role, "availability:read:all")) throw new ForbiddenError();
  const people = await db.employee.findMany({
    where: { category: input.category, status: "ACTIVE" },
    select: { id: true, firstName: true, lastName: true, availabilitySubmissions: { where: { year: input.year, month: input.month } } },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
  });
  return people.map((p) => {
    const s = p.availabilitySubmissions[0];
    return {
      employeeId: p.id,
      name: fullName(p),
      submitted: !!s,
      cannot: (s?.cannotDates ?? []).map(dbDateToString).sort(),
      prefer: (s?.preferDates ?? []).map(dbDateToString).sort(),
      wantedShifts: s?.wantedShifts ?? null,
      note: s?.note ?? "",
      submittedAt: s?.submittedAt ?? null,
    };
  });
}
