import { z } from "zod";
import { can } from "@/domain/roles";
import { dateStringToDbDate, dbDateToString, formatDateLong, formatTime, localToInstant, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { notify } from "@/server/services/notifications";
import type { Actor } from "@/server/services/pay-rates";
import { type RangeDay, type RangeSettingsLike, openEndedWindow, rangeDay } from "../domain/range-time";

/**
 * Inställningar för driving range (tider, QR-incheckning, foto) och avvikande stängningstider. Inget om position: ingen GPS används längre.
 * Läsning kräver bara inloggning (bollplockare behöver stängningstiderna), ändring kräver `range:configure` (Admin).
 */
export type BollplockareSettingsData = {
  defaultCloseTime: string;
  /** Lördag, söndag och allmän helgdag. Null = samma tid som övriga dagar. */
  weekendCloseTime: string | null;
  checkInMarginMinutes: number;
  /** "Du är fortfarande incheckad": påminnelse så här många minuter efter incheckning. */
  clockOutReminderMinutes: number;
  /** Längsta pass: ett pass utan utcheckning stängs automatiskt efter så här många minuter och märks för granskning. */
  maxShiftMinutes: number;
  noShowAfterMinutes: number;
  /** Foto på färdig yta krävs vid utcheckning. */
  photoRequired: boolean;
  /** Foton raderas efter så här många dagar. */
  photoRetentionDays: number;
  /** Namnet som står på skylten med QR-koden. */
  signName: string;
};

const timeStr = z.string().regex(/^(0[6-9]|1[0-9]|2[0-3]):[0-5][0-9]$/, "Ange en tid mellan 06.00 och 23.59.");
const int = (min: number, max: number, label: string) =>
  z.coerce.number().int(`${label} ska vara ett heltal.`).min(min, `${label}: lägst ${min}.`).max(max, `${label}: högst ${max}.`);

export const settingsSchema = z.object({
  defaultCloseTime: timeStr,
  weekendCloseTime: z.preprocess((v) => (v === "" || v === undefined ? null : v), timeStr.nullable()),
  checkInMarginMinutes: int(0, 180, "Incheckningsmarginal"),
  clockOutReminderMinutes: int(30, 1440, "Påminnelse om utcheckning"),
  maxShiftMinutes: int(60, 1440, "Längsta pass"),
  noShowAfterMinutes: int(5, 480, "Utebliven incheckning efter"),
  photoRequired: z.preprocess((v) => v === true || v === "on" || v === "true" || v === "1", z.boolean()),
  photoRetentionDays: int(7, 730, "Lagringstid för foton"),
  signName: z.string().trim().min(1, "Skriv vad som ska stå på skylten.").max(40, "Namnet på skylten får vara högst 40 tecken."),
});

export const DEFAULT_SETTINGS: BollplockareSettingsData = {
  defaultCloseTime: "20:00",
  weekendCloseTime: null,
  checkInMarginMinutes: 20,
  clockOutReminderMinutes: 120,
  maxShiftMinutes: 180,
  noShowAfterMinutes: 30,
  photoRequired: true,
  photoRetentionDays: 90,
  signName: "Rangen",
};

const settingsFields = (r: BollplockareSettingsData): BollplockareSettingsData => ({
  defaultCloseTime: r.defaultCloseTime,
  weekendCloseTime: r.weekendCloseTime,
  checkInMarginMinutes: r.checkInMarginMinutes,
  clockOutReminderMinutes: r.clockOutReminderMinutes,
  maxShiftMinutes: r.maxShiftMinutes,
  noShowAfterMinutes: r.noShowAfterMinutes,
  photoRequired: r.photoRequired,
  photoRetentionDays: r.photoRetentionDays,
  signName: r.signName,
});

/** Inställningarna (standardvärden om ingen rad finns). Raden skapas först när Admin sparar. */
export async function getSettings(db: DbClient): Promise<BollplockareSettingsData> {
  const row = await db.bollplockareSettings.findUnique({ where: { id: "default" } });
  return row ? settingsFields(row) : { ...DEFAULT_SETTINGS };
}

export async function updateSettings(db: PrismaClient, actor: Actor, raw: unknown, now = new Date()): Promise<BollplockareSettingsData> {
  if (!can(actor.role, "range:configure")) throw new ForbiddenError("Endast Admin får ändra inställningar.");
  const parsed = settingsSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Ogiltiga inställningar.");
  const data = parsed.data;
  const before = await getSettings(db);
  await db.$transaction(async (tx) => {
    await tx.bollplockareSettings.upsert({ where: { id: "default" }, create: { id: "default", ...data, updatedById: actor.id }, update: { ...data, updatedById: actor.id } });
    await writeAudit(tx, { actorId: actor.id, action: "BOLLPLOCKARE_SETTINGS_CHANGED", entityType: "BollplockareSettings", entityId: "default", before, after: data });
  });
  // Ändrad stängningstid eller marginal flyttar tidigaste incheckning för alla kommande pass.
  if (before.defaultCloseTime !== data.defaultCloseTime || before.weekendCloseTime !== data.weekendCloseTime || before.checkInMarginMinutes !== data.checkInMarginMinutes) {
    await resyncOpenEndedShifts(db, actor, now);
  }
  return data;
}

// -------------------------------------------------------------------------------------------------------------------
// Avvikande stängningstider och stängda dagar
// -------------------------------------------------------------------------------------------------------------------

export type DayOverrideData = { date: string; closeTime: string | null; isClosed: boolean; note: string | null };

export async function listOverrides(db: DbClient, fromDate: string, toDate: string): Promise<DayOverrideData[]> {
  const rows = await db.bollplockareDayOverride.findMany({
    where: { date: { gte: dateStringToDbDate(fromDate), lte: dateStringToDbDate(toDate) } },
    orderBy: { date: "asc" },
  });
  return rows.map((r) => ({ date: dbDateToString(r.date), closeTime: r.closeTime, isClosed: r.isClosed, note: r.note }));
}

/** Rangens dag (stängningstid, tidigaste incheckning) för ett datum, med avvikelser och inställningar. */
export async function getRangeDay(db: DbClient, date: string, settings?: RangeSettingsLike): Promise<RangeDay> {
  const [s, o] = await Promise.all([settings ?? getSettings(db), db.bollplockareDayOverride.findUnique({ where: { date: dateStringToDbDate(date) } })]);
  return rangeDay(date, s, o);
}

const overrideSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ange ett datum."),
  closed: z.boolean(),
  closeTime: timeStr.nullable().optional(),
  note: z.string().trim().max(200, "Noteringen får vara högst 200 tecken.").nullable().optional(),
});

export async function setDayOverride(db: PrismaClient, actor: Actor, raw: unknown, now = new Date()): Promise<void> {
  if (!can(actor.role, "range:configure")) throw new ForbiddenError("Endast Admin får ändra stängningstider.");
  const parsed = overrideSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Ogiltig dag.");
  const { date, closed, note } = parsed.data;
  if (!closed && !parsed.data.closeTime) throw new ValidationError("Ange en stängningstid, eller markera dagen som stängd.");
  if (Number.isNaN(localToInstant(date, "12:00").getTime())) throw new ValidationError("Ogiltigt datum.");
  const data = { closeTime: closed ? null : (parsed.data.closeTime ?? null), isClosed: closed, note: note?.trim() || null };
  const dbDate = dateStringToDbDate(date);
  await db.$transaction(async (tx) => {
    const before = await tx.bollplockareDayOverride.findUnique({ where: { date: dbDate } });
    await tx.bollplockareDayOverride.upsert({ where: { date: dbDate }, create: { date: dbDate, ...data, createdById: actor.id }, update: data });
    await writeAudit(tx, {
      actorId: actor.id,
      action: "BOLLPLOCKARE_DAY_OVERRIDE_SET",
      entityType: "BollplockareDayOverride",
      entityId: date,
      before: before ? { closeTime: before.closeTime, isClosed: before.isClosed } : undefined,
      after: data,
    });
  });
  await resyncOpenEndedShifts(db, actor, now);
}

export async function removeDayOverride(db: PrismaClient, actor: Actor, date: string, now = new Date()): Promise<void> {
  if (!can(actor.role, "range:configure")) throw new ForbiddenError("Endast Admin får ändra stängningstider.");
  const dbDate = dateStringToDbDate(date);
  await db.$transaction(async (tx) => {
    const before = await tx.bollplockareDayOverride.findUnique({ where: { date: dbDate } });
    if (!before) return;
    await tx.bollplockareDayOverride.delete({ where: { date: dbDate } });
    await writeAudit(tx, { actorId: actor.id, action: "BOLLPLOCKARE_DAY_OVERRIDE_REMOVED", entityType: "BollplockareDayOverride", entityId: date, before: { closeTime: before.closeTime, isClosed: before.isClosed } });
  });
  await resyncOpenEndedShifts(db, actor, now);
}

// -------------------------------------------------------------------------------------------------------------------
// Synkning av pass utan fast sluttid
// -------------------------------------------------------------------------------------------------------------------

/**
 * Räknar om tidigaste incheckning för alla kommande, oinställda pass utan fast sluttid som saknar tidsregistrering,
 * efter ändrad stängningstid, marginal eller avvikande dag. Berörda bollplockare får en notis om tiden ändrats.
 * Pass på en stängd dag lämnas orörda (Admin avgör: ställ in passet). Returnerar antal ändrade pass.
 */
export async function resyncOpenEndedShifts(db: PrismaClient, actor: Actor | null, now = new Date()): Promise<number> {
  const settings = await getSettings(db);
  const today = stockholmDateOf(now);
  const shifts = await db.shift.findMany({
    where: { openEnded: true, workStatus: { not: "CANCELLED" }, localDate: { gte: dateStringToDbDate(today) }, workTimeEntry: null },
    select: { id: true, localDate: true, startsAt: true, endsAt: true, publicationStatus: true, assignedEmployee: { select: { userId: true } } },
  });
  if (shifts.length === 0) return 0;
  const dates = [...new Set(shifts.map((s) => dbDateToString(s.localDate)))];
  const overrides = await db.bollplockareDayOverride.findMany({ where: { date: { in: dates.map(dateStringToDbDate) } } });
  const byDate = new Map(overrides.map((o) => [dbDateToString(o.date), o]));

  let changed = 0;
  for (const s of shifts) {
    const date = dbDateToString(s.localDate);
    const day = rangeDay(date, settings, byDate.get(date));
    const window = openEndedWindow(day);
    if (!window) continue;
    if (window.startsAt.getTime() === s.startsAt.getTime() && window.endsAt.getTime() === s.endsAt.getTime()) continue;
    await db.$transaction(async (tx) => {
      await tx.shift.update({ where: { id: s.id }, data: { startsAt: window.startsAt, endsAt: window.endsAt, version: { increment: 1 } } });
      if (s.publicationStatus === "PUBLISHED" && s.assignedEmployee.userId) {
        const earliest = window.startsAt;
        await notify(tx, {
          userIds: [s.assignedEmployee.userId],
          type: "SHIFT_CHANGED",
          title: `Ändrad incheckningstid ${formatDateLong(localToInstant(date, "12:00"))}`,
          body: `Rangen stänger ${(day.closeTime ?? settings.defaultCloseTime).replace(":", ".")}. Du kan klocka in från ${formatTime(earliest)}.`,
          linkPath: "/bollplockare/schema",
          entityType: "Shift",
          entityId: s.id,
        });
      }
    });
    changed++;
  }
  if (changed > 0) {
    await writeAudit(db, { actorId: actor?.id ?? null, action: "BOLLPLOCKARE_SHIFTS_RESYNCED", entityType: "Shift", metadata: { changed } });
  }
  return changed;
}
