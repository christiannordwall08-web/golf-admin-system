import { formatDayShort } from "@/domain/date-format";
import { createHash, randomUUID } from "node:crypto";
import { monthParam, shiftMonth } from "@/domain/calendar";
import {
  MAX_CLOSING_IMAGE_BYTES,
  MAX_DAY_TOTAL_ORE,
  closingStorageKey,
  detectImage,
  isAllowedClosingDate,
} from "@/domain/daily-closing";
import { isBlurry } from "@/domain/image-sharpness";
import { formatSek } from "@/domain/money";
import { type UserRole, can } from "@/domain/roles";
import { dateStringToDbDate, dbDateToString, monthBounds, stockholmDateOf } from "@/domain/time";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { fullName } from "@/server/queries/mappers";
import type { FileStorage } from "@/server/storage/file-storage";
import { closingRecipientIds, notify } from "./notifications";

/**
 * Dagsavslut: golfshopens personal tar en bild på dagens avslut och skickar in den tillsammans med dagens summa.
 * Bilden hamnar i skyddad lagring (aldrig publik URL), metadata i databasen, och administratörerna som tar emot
 * dagsavslut får en notis direkt. Det syns alltid NÄR och VEM som skickade in.
 */
export type Actor = { id: string; role: UserRole };

export type SubmitClosingInput = {
  /** Stockholm-datum (YYYY-MM-DD) som avslutet gäller. */
  workDate: string;
  /** Dagens summa i ören. */
  dayTotalOre: number;
  /** Uppdelning och moms ur kvittot (valfria, se parseClosingSplit). */
  shopSalesOre?: number | null;
  rangeSalesOre?: number | null;
  vatOre?: number | null;
  note?: string | null;
  /** Skärpa mätt i webbläsaren (null = inte mätt). Ett råd, aldrig ett stopp. */
  sharpnessScore?: number | null;
  bytes: Uint8Array;
  originalName?: string | null;
  now?: Date;
};

export async function submitDailyClosing(
  db: PrismaClient,
  storage: FileStorage,
  actor: Actor,
  input: SubmitClosingInput,
): Promise<{ id: string }> {
  if (!can(actor.role, "dailyclosing:submit")) throw new ForbiddenError("Bara personal i golfshopen kan skicka in dagsavslut.");
  const now = input.now ?? new Date();

  // Den som skickar in är alltid den inloggade personens golfshop-anställning (aldrig ett id från formuläret).
  const employee = await db.employee.findFirst({
    where: { userId: actor.id, category: "GOLFSHOP", status: "ACTIVE" },
    select: { id: true, firstName: true, lastName: true },
  });
  if (!employee) throw new ForbiddenError("Du har ingen aktiv anställning i golfshopen.");

  if (!isAllowedClosingDate(input.workDate, stockholmDateOf(now))) {
    throw new ValidationError("Dagsavslutet kan gälla idag eller de senaste dagarna, inte framåt i tiden.");
  }
  if (!Number.isSafeInteger(input.dayTotalOre) || input.dayTotalOre < 0 || input.dayTotalOre > MAX_DAY_TOTAL_ORE) {
    throw new ValidationError("Dagens summa är ogiltig.");
  }
  const shopSalesOre = input.shopSalesOre ?? null;
  const rangeSalesOre = input.rangeSalesOre ?? null;
  const vatOre = input.vatOre ?? null;
  if ((shopSalesOre === null) !== (rangeSalesOre === null)) throw new ValidationError("Fyll i både golfshopen och rangen, eller ingen av dem.");
  if (shopSalesOre !== null && rangeSalesOre !== null && (shopSalesOre < 0 || rangeSalesOre < 0 || shopSalesOre + rangeSalesOre !== input.dayTotalOre)) {
    throw new ValidationError("Golfshopen och rangen ska tillsammans vara dagens summa.");
  }
  if (vatOre !== null && (!Number.isSafeInteger(vatOre) || vatOre < 0 || vatOre > input.dayTotalOre)) throw new ValidationError("Momsen är ogiltig.");
  const note = input.note?.trim() || null;
  if (note && note.length > 500) throw new ValidationError("Kommentaren får vara högst 500 tecken.");

  if (input.bytes.length === 0) throw new ValidationError("Välj en bild att skicka in.");
  if (input.bytes.length > MAX_CLOSING_IMAGE_BYTES) throw new ValidationError("Bilden är för stor (högst 10 MB).");
  const kind = detectImage(input.bytes);
  if (!kind) throw new ValidationError("Filen är ingen bild som kan användas. Skicka en foto (JPEG, PNG eller WebP).");

  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const workDate = dateStringToDbDate(input.workDate);
  if (await db.dailyClosing.findFirst({ where: { workDate, sha256 }, select: { id: true } })) {
    throw new ValidationError("Den här bilden har redan skickats in för dagen.");
  }

  const key = closingStorageKey(input.workDate, randomUUID(), kind.ext);
  await storage.put(key, input.bytes);
  try {
    return await db.$transaction(async (tx) => {
      const closing = await tx.dailyClosing.create({
        data: {
          workDate,
          uploadedByEmployeeId: employee.id,
          storageKey: key,
          originalFilename: input.originalName?.replace(/[\u0000-\u001f]/g, "").slice(0, 200) || null,
          mimeType: kind.mime,
          sizeBytes: input.bytes.length,
          sha256,
          dayTotalOre: input.dayTotalOre,
          shopSalesOre,
          rangeSalesOre,
          vatOre,
          note,
          sharpnessScore: input.sharpnessScore ?? null,
          uploadedAt: now,
        },
      });
      await writeAudit(tx, {
        actorId: actor.id,
        action: "DAILY_CLOSING_SUBMITTED",
        entityType: "DailyClosing",
        entityId: closing.id,
        after: { workDate: input.workDate, dayTotalOre: input.dayTotalOre, shopSalesOre, rangeSalesOre, vatOre, sizeBytes: input.bytes.length, mime: kind.mime, blurry: isBlurry(input.sharpnessScore) },
      });
      await notify(tx, {
        userIds: await closingRecipientIds(tx),
        type: "DAILY_CLOSING_SUBMITTED",
        title: `Dagsavslut ${formatDayShort(input.workDate)} från ${fullName(employee)}`,
        body: `Dagens summa: ${formatSek(input.dayTotalOre)}${isBlurry(input.sharpnessScore) ? " · Bilden kan vara suddig, kontrollera den." : ""}`,
        linkPath: `/admin/dagsavslut?datum=${input.workDate}`,
        entityType: "DailyClosing",
        entityId: closing.id,
      });
      return { id: closing.id };
    });
  } catch (e) {
    await storage.delete(key).catch(() => undefined); // ingen föräldralös fil om databasen sa nej
    throw e;
  }
}

/** En rättelse är en ny rad (senast inskickade per dag gäller) vars kommentar börjar med detta. Originalet och dess bild ändras aldrig. */
export const CORRECTION_PREFIX = "Rättat av Admin: ";
export const isCorrectionNote = (note: string | null): boolean => !!note && note.startsWith(CORRECTION_PREFIX);

export type ClosingRow = {
  id: string;
  workDate: string;
  uploadedAt: Date;
  employeeName: string;
  dayTotalOre: number;
  shopSalesOre: number | null;
  rangeSalesOre: number | null;
  vatOre: number | null;
  /** Rättat av Admin (ersätter ett tidigare avslut samma dag; originalet finns kvar). */
  corrected: boolean;
  note: string | null;
  status: "SUBMITTED" | "REVIEWED";
  reviewedAt: Date | null;
  reviewedByName: string | null;
  sizeBytes: number;
  mimeType: string;
  /** Webbläsarens skärpemätning sa att bilden kan vara suddig. */
  blurry: boolean;
};

export type ClosingDay = {
  date: string;
  closings: ClosingRow[];
  /** Dagens summa = den senast inskickade (en ny inskickning ersätter, den läggs inte ovanpå). */
  dayTotalOre: number;
};

export type ClosingsMonth = {
  days: ClosingDay[];
  /** Passerade dagar i månaden då golfshopen hade pass men inget avslut skickats in. */
  missingDates: string[];
  monthTotalOre: number;
  newCount: number;
};

const closingSelect = {
  id: true,
  workDate: true,
  uploadedAt: true,
  dayTotalOre: true,
  shopSalesOre: true,
  rangeSalesOre: true,
  vatOre: true,
  note: true,
  status: true,
  reviewedAt: true,
  sizeBytes: true,
  mimeType: true,
  sharpnessScore: true,
  uploadedBy: { select: { firstName: true, lastName: true } },
  reviewedBy: { select: { name: true, email: true } },
} as const;

function toRow(r: {
  id: string;
  workDate: Date;
  uploadedAt: Date;
  dayTotalOre: number;
  shopSalesOre: number | null;
  rangeSalesOre: number | null;
  vatOre: number | null;
  note: string | null;
  status: "SUBMITTED" | "REVIEWED";
  reviewedAt: Date | null;
  sizeBytes: number;
  mimeType: string;
  sharpnessScore: number | null;
  uploadedBy: { firstName: string; lastName: string };
  reviewedBy: { name: string | null; email: string } | null;
}): ClosingRow {
  return {
    id: r.id,
    workDate: dbDateToString(r.workDate),
    uploadedAt: r.uploadedAt,
    employeeName: fullName(r.uploadedBy),
    dayTotalOre: r.dayTotalOre,
    shopSalesOre: r.shopSalesOre,
    rangeSalesOre: r.rangeSalesOre,
    vatOre: r.vatOre,
    corrected: isCorrectionNote(r.note),
    note: r.note,
    status: r.status,
    reviewedAt: r.reviewedAt,
    reviewedByName: r.reviewedBy ? (r.reviewedBy.name ?? r.reviewedBy.email) : null,
    sizeBytes: r.sizeBytes,
    mimeType: r.mimeType,
    blurry: isBlurry(r.sharpnessScore),
  };
}

/** Administratörens vy över en månad: alla avslut grupperade per dag, med vem och när, samt saknade dagar. */
export async function getClosingsMonth(
  db: DbClient,
  actor: Actor,
  input: { year: number; month: number; now?: Date; /** Visa bara det en person skickat in. */ employeeId?: string },
): Promise<ClosingsMonth> {
  if (!can(actor.role, "dailyclosing:read:all")) throw new ForbiddenError();
  const now = input.now ?? new Date();
  const { start, end } = monthBounds(input.year, input.month);
  // workDate är en ren DATUM-kolumn: jämför med datum (inte med månadsgränsens tidpunkt, som är 22.00/23.00 UTC dagen före).
  const next = shiftMonth(input, 1);
  const first = dateStringToDbDate(`${monthParam(input)}-01`);
  const firstOfNext = dateStringToDbDate(`${monthParam(next)}-01`);
  const rows = await db.dailyClosing.findMany({
    where: { workDate: { gte: first, lt: firstOfNext }, ...(input.employeeId ? { uploadedByEmployeeId: input.employeeId } : {}) },
    select: closingSelect,
    orderBy: [{ workDate: "desc" }, { uploadedAt: "desc" }],
  });
  const byDate = new Map<string, ClosingRow[]>();
  for (const r of rows.map(toRow)) byDate.set(r.workDate, [...(byDate.get(r.workDate) ?? []), r]);
  const days: ClosingDay[] = [...byDate.entries()].map(([date, closings]) => ({ date, closings, dayTotalOre: closings[0].dayTotalOre }));

  const today = stockholmDateOf(now);
  const golfshopDays = await db.shift.findMany({
    where: { category: "GOLFSHOP", workStatus: { not: "CANCELLED" }, publicationStatus: "PUBLISHED", startsAt: { gte: start, lt: end } },
    select: { localDate: true },
    distinct: ["localDate"],
  });
  // Saknade dagar gäller dagen som helhet, så de visas bara utan personfilter.
  const missingDates = input.employeeId
    ? []
    : golfshopDays
        .map((s) => dbDateToString(s.localDate))
        .filter((d) => d < today && !byDate.has(d))
        .sort();

  return {
    days,
    missingDates,
    monthTotalOre: days.reduce((n, d) => n + d.dayTotalOre, 0),
    newCount: rows.filter((r) => r.status === "SUBMITTED").length,
  };
}

/** Dagens summa för ett datum (för översikten), eller null om inget skickats in. */
export async function getClosingForDate(db: DbClient, actor: Actor, date: string): Promise<{ dayTotalOre: number; count: number } | null> {
  if (!can(actor.role, "dailyclosing:read:all")) throw new ForbiddenError();
  const rows = await db.dailyClosing.findMany({ where: { workDate: dateStringToDbDate(date) }, orderBy: { uploadedAt: "desc" }, select: { dayTotalOre: true } });
  return rows.length ? { dayTotalOre: rows[0].dayTotalOre, count: rows.length } : null;
}

/** Den inloggade personalens egna inskickade avslut (bara sina egna). */
export async function listMyClosings(db: DbClient, userId: string, limit = 15): Promise<ClosingRow[]> {
  const rows = await db.dailyClosing.findMany({
    where: { uploadedBy: { userId } },
    select: closingSelect,
    orderBy: { uploadedAt: "desc" },
    take: limit,
  });
  return rows.map(toRow);
}

/** Bilden. Administratörer (som får läsa alla avslut) och personen som skickade in den får se den, ingen annan. */
export async function readClosingImage(
  db: DbClient,
  storage: FileStorage,
  actor: Actor,
  id: string,
): Promise<{ bytes: Uint8Array; mimeType: string; filename: string }> {
  const c = await db.dailyClosing.findUnique({
    where: { id },
    select: { storageKey: true, mimeType: true, workDate: true, uploadedBy: { select: { userId: true } } },
  });
  const allowed = c && (can(actor.role, "dailyclosing:read:all") || c.uploadedBy.userId === actor.id);
  if (!c || !allowed) throw new NotFoundError("Bilden finns inte."); // samma svar oavsett: avslöjar inte att den finns
  const ext = c.mimeType === "image/png" ? "png" : c.mimeType === "image/webp" ? "webp" : "jpg";
  // Filen kan saknas på disken (t.ex. återställd backup utan filerna). Det är ett 404 med begripligt meddelande, inte ett serverfel.
  // Andra fel (t.ex. fel APP_SECRET vid dekryptering) maskeras inte.
  const bytes = await storage.get(c.storageKey).catch((e: unknown) => {
    if ((e as { code?: string } | null)?.code === "ENOENT") throw new NotFoundError("Bilden finns inte längre i lagringen. Be den som driftar systemet kontrollera backupen av filerna.");
    throw e;
  });
  return { bytes, mimeType: c.mimeType, filename: `dagsavslut-${dbDateToString(c.workDate)}.${ext}` };
}

/** Administratören markerar ett avslut som granskat. Idempotent. */
export async function markClosingReviewed(db: PrismaClient, actor: Actor, id: string, now = new Date()): Promise<void> {
  if (!can(actor.role, "dailyclosing:read:all")) throw new ForbiddenError();
  await db.$transaction(async (tx) => {
    const c = await tx.dailyClosing.findUnique({ where: { id }, select: { status: true } });
    if (!c) throw new NotFoundError("Dagsavslutet finns inte.");
    if (c.status === "REVIEWED") return;
    await tx.dailyClosing.update({ where: { id }, data: { status: "REVIEWED", reviewedAt: now, reviewedById: actor.id } });
    await writeAudit(tx, { actorId: actor.id, action: "DAILY_CLOSING_REVIEWED", entityType: "DailyClosing", entityId: id });
  });
}

export type ClosingsArchive = {
  years: { year: number; months: { month: number; count: number; newCount: number; totalOre: number }[] }[];
  /** Alla som skickat in något, för filtret "Person". */
  people: { id: string; name: string }[];
};

/**
 * Arkivets träd: år, månader och hur många avslut som finns i varje, så att Admin kan hoppa direkt till en månad.
 * Summan per månad räknar varje dag en gång (den senast inskickade).
 */
export async function getClosingsArchive(db: DbClient, actor: Actor): Promise<ClosingsArchive> {
  if (!can(actor.role, "dailyclosing:read:all")) throw new ForbiddenError();
  const rows = await db.dailyClosing.findMany({
    select: { workDate: true, status: true, dayTotalOre: true, uploadedAt: true, uploadedByEmployeeId: true, uploadedBy: { select: { firstName: true, lastName: true } } },
    orderBy: { uploadedAt: "desc" },
  });
  const months = new Map<string, { year: number; month: number; count: number; newCount: number; days: Map<string, number> }>();
  const people = new Map<string, string>();
  for (const r of rows) {
    const d = dbDateToString(r.workDate);
    const key = d.slice(0, 7);
    const m = months.get(key) ?? { year: Number(d.slice(0, 4)), month: Number(d.slice(5, 7)), count: 0, newCount: 0, days: new Map<string, number>() };
    m.count++;
    if (r.status === "SUBMITTED") m.newCount++;
    if (!m.days.has(d)) m.days.set(d, r.dayTotalOre); // senast inskickade först
    months.set(key, m);
    people.set(r.uploadedByEmployeeId, fullName(r.uploadedBy));
  }
  const years = new Map<number, ClosingsArchive["years"][number]>();
  for (const m of [...months.values()].sort((a, b) => b.year - a.year || b.month - a.month)) {
    const y = years.get(m.year) ?? { year: m.year, months: [] };
    y.months.push({ month: m.month, count: m.count, newCount: m.newCount, totalOre: [...m.days.values()].reduce((n, v) => n + v, 0) });
    years.set(m.year, y);
  }
  return { years: [...years.values()], people: [...people.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "sv")) };
}

export type CorrectClosingInput = {
  /** Det avslut som rättas (vilket som helst av dagens avslut; dagen och bilden hämtas därifrån). */
  closingId: string;
  dayTotalOre: number;
  shopSalesOre?: number | null;
  rangeSalesOre?: number | null;
  vatOre?: number | null;
  /** Obligatorisk anledning. */
  reason: string;
  now?: Date;
};

/**
 * Admin lägger in ett rättat dagsavslut. Det blir en NY rad för samma dag (så "senast inskickade per dag gäller" ger de nya
 * summorna) med en kopia av bilden; originalraden och dess bild rörs aldrig. Den som skickade in får en notis, och rättelsen loggas
 * (med före/efter) i samma transaktion.
 */
export async function correctDailyClosing(
  db: PrismaClient,
  storage: FileStorage,
  actor: Actor,
  input: CorrectClosingInput,
): Promise<{ id: string }> {
  if (!can(actor.role, "dailyclosing:read:all")) throw new ForbiddenError("Bara Admin kan rätta ett dagsavslut.");
  const now = input.now ?? new Date();
  const reason = input.reason.trim();
  if (!reason) throw new ValidationError("Ange en anledning till rättelsen.");
  if (reason.length > 400) throw new ValidationError("Anledningen får vara högst 400 tecken.");
  const { dayTotalOre } = input;
  const shopSalesOre = input.shopSalesOre ?? null;
  const rangeSalesOre = input.rangeSalesOre ?? null;
  const vatOre = input.vatOre ?? null;
  if (!Number.isSafeInteger(dayTotalOre) || dayTotalOre < 0 || dayTotalOre > MAX_DAY_TOTAL_ORE) throw new ValidationError("Dagens summa är ogiltig.");
  if ((shopSalesOre === null) !== (rangeSalesOre === null)) throw new ValidationError("Fyll i både golfshopen och rangen, eller ingen av dem.");
  if (shopSalesOre !== null && rangeSalesOre !== null && (shopSalesOre < 0 || rangeSalesOre < 0 || shopSalesOre + rangeSalesOre !== dayTotalOre)) {
    throw new ValidationError("Golfshopen och rangen ska tillsammans vara dagens summa.");
  }
  if (vatOre !== null && (!Number.isSafeInteger(vatOre) || vatOre < 0 || vatOre > dayTotalOre)) throw new ValidationError("Momsen är ogiltig.");

  const orig = await db.dailyClosing.findUnique({ where: { id: input.closingId } });
  if (!orig) throw new NotFoundError("Dagsavslutet finns inte.");
  const date = dbDateToString(orig.workDate);
  const ext = orig.mimeType === "image/png" ? "png" : orig.mimeType === "image/webp" ? "webp" : "jpg";
  const bytes = await storage.get(orig.storageKey).catch((e: unknown) => {
    if ((e as { code?: string } | null)?.code === "ENOENT") throw new NotFoundError("Originalbilden finns inte i lagringen, så avslutet kan inte rättas.");
    throw e;
  });
  const key = closingStorageKey(date, randomUUID(), ext);
  await storage.put(key, bytes);
  try {
    return await db.$transaction(async (tx) => {
      const closing = await tx.dailyClosing.create({
        data: {
          workDate: orig.workDate,
          uploadedByEmployeeId: orig.uploadedByEmployeeId,
          storageKey: key,
          originalFilename: orig.originalFilename,
          mimeType: orig.mimeType,
          sizeBytes: orig.sizeBytes,
          sha256: orig.sha256,
          dayTotalOre,
          shopSalesOre,
          rangeSalesOre,
          vatOre,
          note: `${CORRECTION_PREFIX}${reason}`,
          sharpnessScore: orig.sharpnessScore,
          uploadedAt: now,
        },
      });
      await writeAudit(tx, {
        actorId: actor.id,
        action: "DAILY_CLOSING_CORRECTED",
        entityType: "DailyClosing",
        entityId: closing.id,
        before: { replacesId: orig.id, workDate: date, dayTotalOre: orig.dayTotalOre, shopSalesOre: orig.shopSalesOre, rangeSalesOre: orig.rangeSalesOre, vatOre: orig.vatOre },
        after: { workDate: date, dayTotalOre, shopSalesOre, rangeSalesOre, vatOre },
        metadata: { reason },
      });
      const submitter = await tx.employee.findUnique({ where: { id: orig.uploadedByEmployeeId }, select: { userId: true } });
      if (submitter?.userId && submitter.userId !== actor.id) {
        await notify(tx, {
          userIds: [submitter.userId],
          type: "DAILY_CLOSING_SUBMITTED",
          title: `Admin har rättat ditt dagsavslut ${formatDayShort(date)}`,
          body: `Ny summa: ${formatSek(dayTotalOre)}. Anledning: ${reason.slice(0, 150)}`,
          linkPath: "/golfshop/dagsavslut",
          entityType: "DailyClosing",
          entityId: closing.id,
        });
      }
      return { id: closing.id };
    });
  } catch (e) {
    await storage.delete(key).catch(() => undefined);
    throw e;
  }
}
