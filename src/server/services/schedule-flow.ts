import { type WorkCategory, CATEGORY_LABEL } from "@/domain/roles";
import {
  FIRST_REMINDER_AFTER_HOURS,
  MAX_REMINDERS_PER_SCHEDULE,
  PUBLISH_TARGET_DAY,
  REMINDER_EVERY_HOURS,
  type PublishDue,
  type ScheduleCounts,
  type ScheduleFlowStatus,
  publishDue,
  scheduleFlowStatus,
} from "@/domain/schedule-flow";
import { formatMonthYear, stockholmDateOf, stockholmYearMonth } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ConflictError, ValidationError } from "@/server/errors";
import { assertCan, fullName } from "@/server/queries/mappers";
import { adminUserIds, notify } from "./notifications";
import type { Actor } from "./pay-rates";

/**
 * Schemaflödet på månadsnivå (se src/domain/schedule-flow.ts): vilket läge schemat har, vem som inte svarat, påminnelser till dem,
 * påminnelse till Admin när schemat ska ut (omkring den 15:e) och att Admin fastställer schemat ("Slutgiltigt").
 * Inget här publicerar eller ändrar något pass. Notiser är de enda automatiska handlingarna, och Admin bestämmer alltid själv.
 */

const pad = (n: number) => String(n).padStart(2, "0");
const ymKey = (year: number, month: number) => `${year}-${pad(month)}`;
export const schedulePath = (category: WorkCategory, year: number, month: number) => `${category === "BOLLPLOCKARE" ? "/bollplockare" : "/golfshop"}/schema?m=${ymKey(year, month)}`;
const adminSchedulePath = (category: WorkCategory, year: number, month: number) => `/admin/schema?kat=${category === "BOLLPLOCKARE" ? "bollplockare" : "golfshop"}&m=${ymKey(year, month)}`;

export type NotAnswered = { employeeId: string; userId: string | null; name: string; count: number };

export type ScheduleFlow = {
  category: WorkCategory;
  year: number;
  month: number;
  status: ScheduleFlowStatus;
  counts: ScheduleCounts;
  publishedAt: Date | null;
  finalizedAt: Date | null;
  /** Personer med kommande pass som de inte svarat på (flest först). */
  notAnswered: NotAnswered[];
  /** Personer som bett om en ändring. */
  changeRequests: { employeeId: string; name: string; count: number }[];
};

type Row = {
  version: number;
  workStatus: string;
  publicationStatus: "DRAFT" | "PUBLISHED";
  approvalStatus: "PENDING" | "APPROVED" | "CHANGE_REQUESTED" | "APPROVED_AFTER_SWAP";
  startsAt: Date;
  endsAt: Date;
  openEnded: boolean;
  assignedEmployee: { id: string; firstName: string; lastName: string; userId: string | null };
};

const fingerprintOf = (rows: readonly { version: number }[]) => `${rows.length}:${rows.reduce((n, r) => n + r.version, 0)}`;
/** Ett pass som man fortfarande kan svara på (har inte börjat). */
const answerable = (s: Pick<Row, "startsAt" | "endsAt" | "openEnded">, now: Date) => (s.openEnded ? s.startsAt > now : s.endsAt > now);

async function loadSchedule(db: DbClient, category: WorkCategory, year: number, month: number) {
  const schedule = await db.schedule.findUnique({ where: { category_year_month: { category, year, month } } });
  if (!schedule) return { schedule: null, rows: [] as Row[] };
  const rows = (await db.shift.findMany({
    where: { scheduleId: schedule.id },
    select: {
      version: true,
      workStatus: true,
      publicationStatus: true,
      approvalStatus: true,
      startsAt: true,
      endsAt: true,
      openEnded: true,
      assignedEmployee: { select: { id: true, firstName: true, lastName: true, userId: true } },
    },
  })) as Row[];
  return { schedule, rows };
}

function summarize(rows: readonly Row[], now: Date) {
  const counts: ScheduleCounts = { draft: 0, pending: 0, approved: 0, changeRequested: 0 };
  const notAnswered = new Map<string, NotAnswered>();
  const changes = new Map<string, { employeeId: string; name: string; count: number }>();
  for (const s of rows) {
    if (s.workStatus === "CANCELLED") continue;
    if (s.publicationStatus === "DRAFT") {
      counts.draft++;
      continue;
    }
    if (s.approvalStatus === "APPROVED" || s.approvalStatus === "APPROVED_AFTER_SWAP") {
      counts.approved++;
      continue;
    }
    if (!answerable(s, now)) continue; // gamla pass går inte att svara på
    const e = s.assignedEmployee;
    const name = fullName(e);
    if (s.approvalStatus === "CHANGE_REQUESTED") {
      counts.changeRequested++;
      const c = changes.get(e.id) ?? { employeeId: e.id, name, count: 0 };
      c.count++;
      changes.set(e.id, c);
    } else {
      counts.pending++;
      const c = notAnswered.get(e.id) ?? { employeeId: e.id, userId: e.userId, name, count: 0 };
      c.count++;
      notAnswered.set(e.id, c);
    }
  }
  const byCount = <T extends { count: number; name: string }>(a: T, b: T) => b.count - a.count || a.name.localeCompare(b.name, "sv");
  return { counts, notAnswered: [...notAnswered.values()].sort(byCount), changeRequests: [...changes.values()].sort(byCount) };
}

export async function getScheduleFlow(db: DbClient, actor: Actor, input: { category: WorkCategory; year: number; month: number; now?: Date }): Promise<ScheduleFlow> {
  assertCan(actor, "schedule:read:all");
  return computeFlow(db, input.category, input.year, input.month, input.now ?? new Date());
}

async function computeFlow(db: DbClient, category: WorkCategory, year: number, month: number, now: Date): Promise<ScheduleFlow> {
  const { schedule, rows } = await loadSchedule(db, category, year, month);
  const { counts, notAnswered, changeRequests } = summarize(rows, now);
  const finalized = !!schedule?.finalizedAt && schedule.finalizedFingerprint === fingerprintOf(rows);
  return {
    category,
    year,
    month,
    status: scheduleFlowStatus(counts, finalized),
    counts,
    publishedAt: schedule?.publishedAt ?? null,
    finalizedAt: finalized ? schedule!.finalizedAt : null,
    notAnswered,
    changeRequests,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Fastställ schemat
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Admin fastställer schemat ("Slutgiltigt"). Kräver att allt är publicerat och att ingen har en obesvarad ändringsbegäran.
 * Pass som personalen inte svarat på hindrar inte om Admin uttryckligen väljer det (`acceptUnanswered`): beslutet ligger hos Admin.
 * Fastställandet gäller så länge inget pass skapas eller ändras. Därefter är schemat "Godkänt" igen och kan fastställas på nytt.
 */
export async function finalizeSchedule(
  db: PrismaClient,
  actor: Actor,
  input: { category: WorkCategory; year: number; month: number; acceptUnanswered?: boolean; now?: Date },
): Promise<{ notified: number }> {
  assertCan(actor, "schedule:publish");
  const now = input.now ?? new Date();
  const flow = await computeFlow(db, input.category, input.year, input.month, now);
  if (flow.status === "FINAL") throw new ConflictError("Schemat är redan fastställt.");
  if (flow.status === "EMPTY" || flow.status === "DRAFT") throw new ValidationError("Publicera schemat först. Personalen har inte fått det än.");
  if (flow.counts.draft > 0) throw new ValidationError(`Det finns ${flow.counts.draft} pass som inte är publicerade. Publicera dem först.`);
  if (flow.counts.changeRequested > 0) throw new ValidationError("Någon har bett om en ändring. Lös den under Passbyten först.");
  if (flow.counts.pending > 0 && !input.acceptUnanswered) {
    throw new ValidationError(`${flow.counts.pending} pass är inte besvarade (${flow.notAnswered.map((n) => n.name).join(", ")}). Skicka en påminnelse, eller fastställ ändå.`);
  }
  const { schedule, rows } = await loadSchedule(db, input.category, input.year, input.month);
  if (!schedule) throw new ValidationError("Schemat finns inte.");
  const userIds = [...new Set(rows.filter((r) => r.workStatus !== "CANCELLED" && r.publicationStatus === "PUBLISHED" && r.assignedEmployee.userId).map((r) => r.assignedEmployee.userId as string))];
  return db.$transaction(async (tx) => {
    await tx.schedule.update({ where: { id: schedule.id }, data: { finalizedAt: now, finalizedById: actor.id, finalizedFingerprint: fingerprintOf(rows) } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: "SCHEDULE_FINALIZED",
      entityType: "Schedule",
      entityId: schedule.id,
      metadata: { category: input.category, year: input.year, month: input.month, unanswered: flow.counts.pending },
    });
    const notified = await notify(tx, {
      userIds,
      type: "SCHEDULE_FINALIZED",
      title: `Schemat för ${formatMonthYear(input.year, input.month)} är fastställt`,
      body: "Det här är det fastställda schemat. Vill du ändra något, be om ett passbyte.",
      linkPath: schedulePath(input.category, input.year, input.month),
      entityType: "Schedule",
      entityId: schedule.id,
    });
    return { notified };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Påminnelser
// ---------------------------------------------------------------------------------------------------------------------

async function sendReminders(db: DbClient, scheduleId: string, category: WorkCategory, year: number, month: number, people: readonly NotAnswered[], now: Date, minGapHours: number, applyCap: boolean): Promise<number> {
  let sent = 0;
  for (const p of people) {
    if (!p.userId) continue;
    const previous = await db.notification.findMany({ where: { userId: p.userId, type: "SCHEDULE_REMINDER", entityType: "Schedule", entityId: scheduleId }, select: { createdAt: true }, orderBy: { createdAt: "desc" } });
    if (applyCap && previous.length >= MAX_REMINDERS_PER_SCHEDULE) continue;
    if (previous[0] && now.getTime() - previous[0].createdAt.getTime() < minGapHours * 3_600_000) continue;
    sent += await notify(db, {
      userIds: [p.userId],
      type: "SCHEDULE_REMINDER",
      title: `Du har ${p.count} ${p.count === 1 ? "pass" : "pass"} att svara på i ${formatMonthYear(year, month)}`,
      body: "Godkänn passen, eller be om ändring om du inte kan jobba.",
      linkPath: schedulePath(category, year, month),
      entityType: "Schedule",
      entityId: scheduleId,
      at: now,
    });
  }
  return sent;
}

/** Admin skickar en påminnelse till de som inte svarat. Samma person får högst en per timme, så att det inte blir spam. */
export async function remindUnanswered(db: PrismaClient, actor: Actor, input: { category: WorkCategory; year: number; month: number; now?: Date }): Promise<{ sent: number; withoutLogin: number }> {
  assertCan(actor, "schedule:publish");
  const now = input.now ?? new Date();
  const { schedule, rows } = await loadSchedule(db, input.category, input.year, input.month);
  if (!schedule) throw new ValidationError("Schemat finns inte.");
  const { notAnswered } = summarize(rows, now);
  if (notAnswered.length === 0) throw new ValidationError("Alla har svarat. Det finns ingen att påminna.");
  const sent = await sendReminders(db, schedule.id, input.category, input.year, input.month, notAnswered, now, 1, false);
  await writeAudit(db, { actorId: actor.id, action: "SCHEDULE_REMINDER_SENT", entityType: "Schedule", entityId: schedule.id, metadata: { category: input.category, year: input.year, month: input.month, sent } });
  return { sent, withoutLogin: notAnswered.filter((n) => !n.userId).length };
}

const DUE_TITLE: Record<PublishDue["stage"], (what: string) => string> = {
  SOON: (what) => `Snart dags att skicka ut schemat: ${what}`,
  DUE: (what) => `Idag är dagen att skicka ut schemat: ${what}`,
  LATE: (what) => `Schemat är försenat: ${what}`,
};

/** Grupper med personal vars schema för nästa månad ännu inte är utskickat, när det börjar bli dags. Bara läsning. */
export async function getPublishDue(db: DbClient, now: Date = new Date()): Promise<(PublishDue & { category: WorkCategory; label: string; status: ScheduleFlowStatus })[]> {
  const due = publishDue(now);
  if (!due) return [];
  const out: (PublishDue & { category: WorkCategory; label: string; status: ScheduleFlowStatus })[] = [];
  for (const category of ["GOLFSHOP", "BOLLPLOCKARE"] as const) {
    if ((await db.employee.count({ where: { category, status: "ACTIVE" } })) === 0) continue;
    const flow = await computeFlow(db, category, due.year, due.month, now);
    if (flow.status === "EMPTY" || flow.status === "DRAFT") out.push({ ...due, category, label: `${CATEGORY_LABEL[category]} · ${formatMonthYear(due.year, due.month)}`, status: flow.status });
  }
  return out;
}

/**
 * Automatiska kontroller (körs av cron via /api/internal/sweeps): påminner Admin när schemat för nästa månad ska ut, och påminner
 * personal som inte svarat. Varje påminnelse skickas en gång per steg respektive högst var 48:e timme (och högst tre gånger per schema).
 */
export async function runScheduleSweeps(db: PrismaClient, now: Date = new Date()): Promise<{ publishDueNotified: number; remindersSent: number; availabilityRequested: number }> {
  let publishDueNotified = 0;
  for (const d of await getPublishDue(db, now)) {
    const entityId = `${d.category}:${ymKey(d.year, d.month)}:${d.stage}`;
    if (await db.notification.findFirst({ where: { type: "SCHEDULE_PUBLISH_DUE", entityType: "Schedule", entityId }, select: { id: true } })) continue;
    publishDueNotified += await notify(db, {
      userIds: await adminUserIds(db),
      type: "SCHEDULE_PUBLISH_DUE",
      title: DUE_TITLE[d.stage](d.label),
      body: d.stage === "SOON" ? "Schemat brukar skickas ut omkring den 15:e. Personalen behöver tid att svara." : "Personalen ser inte schemat förrän du publicerar det.",
      linkPath: adminSchedulePath(d.category, d.year, d.month),
      entityType: "Schedule",
      entityId,
      at: now,
    });
  }

  let remindersSent = 0;
  const cur = stockholmYearMonth(now);
  const next = cur.month === 12 ? { year: cur.year + 1, month: 1 } : { year: cur.year, month: cur.month + 1 };
  for (const ym of [cur, next]) {
    for (const category of ["GOLFSHOP", "BOLLPLOCKARE"] as const) {
      const { schedule, rows } = await loadSchedule(db, category, ym.year, ym.month);
      if (!schedule?.publishedAt || now.getTime() - schedule.publishedAt.getTime() < FIRST_REMINDER_AFTER_HOURS * 3_600_000) continue;
      if (schedule.finalizedAt && schedule.finalizedFingerprint === fingerprintOf(rows)) continue;
      const { notAnswered } = summarize(rows, now);
      remindersSent += await sendReminders(db, schedule.id, category, ym.year, ym.month, notAnswered, now, REMINDER_EVERY_HOURS, true);
    }
  }

  // Önskemål: från den 1:a i månaden får personalen en uppmaning att lämna sina önskemål för nästa månad (en gång per person och månad).
  let availabilityRequested = 0;
  if (Number(stockholmDateOf(now).slice(8)) <= PUBLISH_TARGET_DAY) {
    for (const category of ["GOLFSHOP", "BOLLPLOCKARE"] as const) {
      const people = await db.employee.findMany({
        where: { category, status: "ACTIVE", userId: { not: null }, availabilitySubmissions: { none: { year: next.year, month: next.month } } },
        select: { userId: true },
      });
      for (const p of people) {
        const entityId = `${p.userId}:${ymKey(next.year, next.month)}`;
        if (await db.notification.findFirst({ where: { type: "AVAILABILITY_REQUESTED", entityType: "Availability", entityId }, select: { id: true } })) continue;
        availabilityRequested += await notify(db, {
          userIds: [p.userId as string],
          type: "AVAILABILITY_REQUESTED",
          title: `Lämna dina önskemål för ${formatMonthYear(next.year, next.month)}`,
          body: "Tala om vilka dagar du inte kan och vilka du gärna jobbar, innan schemat görs.",
          linkPath: `/${category === "BOLLPLOCKARE" ? "bollplockare" : "golfshop"}/ledighet`,
          entityType: "Availability",
          entityId,
          at: now,
        });
      }
    }
  }
  return { publishDueNotified, remindersSent, availabilityRequested };
}
