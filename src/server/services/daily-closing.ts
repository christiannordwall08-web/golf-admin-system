import { createHash, randomUUID } from "node:crypto";
import { monthParam, shiftMonth } from "@/domain/calendar";
import {
  MAX_CLOSING_IMAGE_BYTES,
  MAX_DAY_TOTAL_ORE,
  HEIC_MESSAGE,
  closingStorageKey,
  detectImage,
  isAllowedClosingDate,
  isHeic,
  sanitizeJpeg,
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
  if (isHeic(input.bytes)) throw new ValidationError(HEIC_MESSAGE);
  const kind = detectImage(input.bytes);
  if (!kind) throw new ValidationError("Filen är ingen bild som kan användas. Skicka ett foto (JPEG, PNG eller WebP).");
  // Plats, telefonmodell och annan metadata tas bort innan bilden sparas (och därmed innan den kan hamna i en export).
  const bytes = kind.mime === "image/jpeg" ? sanitizeJpeg(input.bytes) : input.bytes;
  if (!bytes) throw new ValidationError("Bilden gick inte att läsa. Ta en ny bild.");

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const workDate = dateStringToDbDate(input.workDate);
  // Samma bild med samma summa är en dubblett. Samma bild med en annan summa är en rättelse av en felskriven summa.
  const sameImage = await db.dailyClosing.findMany({ where: { workDate, sha256 }, select: { id: true, dayTotalOre: true } });
  if (sameImage.some((c) => c.dayTotalOre === input.dayTotalOre)) {
    throw new ValidationError("Den här bilden har redan skickats in för dagen med samma summa.");
  }
  const correctionOf = sameImage[0]?.id ?? null;

  const key = closingStorageKey(input.workDate, randomUUID(), kind.ext);
  await storage.put(key, bytes);
  try {
    return await db.$transaction(async (tx) => {
      const closing = await tx.dailyClosing.create({
        data: {
          workDate,
          uploadedByEmployeeId: employee.id,
          storageKey: key,
          originalFilename: input.originalName?.replace(/[\u0000-\u001f]/g, "").slice(0, 200) || null,
          mimeType: kind.mime,
          sizeBytes: bytes.length,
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
        after: { workDate: input.workDate, dayTotalOre: input.dayTotalOre, shopSalesOre, rangeSalesOre, vatOre, sizeBytes: bytes.length, mime: kind.mime, blurry: isBlurry(input.sharpnessScore), correctionOf },
      });
      await notify(tx, {
        userIds: await closingRecipientIds(tx),
        type: "DAILY_CLOSING_SUBMITTED",
        title: `${correctionOf ? "Rättad summa: dagsavslut" : "Dagsavslut"} ${input.workDate} från ${fullName(employee)}`,
        body: `Dagens summa: ${formatSek(input.dayTotalOre)}${correctionOf ? " (samma bild, ny summa)" : ""}${isBlurry(input.sharpnessScore) ? " · Bilden kan vara suddig, kontrollera den." : ""}`,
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

export type ClosingRow = {
  id: string;
  workDate: string;
  uploadedAt: Date;
  employeeName: string;
  dayTotalOre: number;
  note: string | null;
  status: "SUBMITTED" | "REVIEWED";
  reviewedAt: Date | null;
  reviewedByName: string | null;
  sizeBytes: number;
  mimeType: string;
  /** Webbläsarens skärpemätning sa att bilden kan vara suddig. */
  blurry: boolean;
  /** Ersatt av en senare inskickning samma dag (räknas inte i dagens summa). Avgörs alltid bland ALLA dagens avslut. */
  superseded: boolean;
  /** Samma bild som ett tidigare avslut samma dag men med en annan summa: en rättelse av summan. */
  correction: boolean;
};

export type ClosingDay = {
  date: string;
  closings: ClosingRow[];
  /** Dagens summa = den senast inskickade (en ny inskickning ersätter, den läggs inte ovanpå). */
  dayTotalOre: number;
};

export type ClosingsMonth = {
  /** Med personfilter: bara dagar där personen skickat in något, och bara personens rader. Dagens summa gäller ändå hela dagen. */
  days: ClosingDay[];
  /** Passerade dagar i månaden då golfshopen hade pass men inget avslut skickats in. */
  missingDates: string[];
  /** Summan av dagarnas summor. Med personfilter: bara dagar där personens avslut är det gällande. */
  monthTotalOre: number;
  newCount: number;
};

const closingSelect = {
  id: true,
  workDate: true,
  uploadedAt: true,
  dayTotalOre: true,
  note: true,
  status: true,
  reviewedAt: true,
  sizeBytes: true,
  mimeType: true,
  sharpnessScore: true,
  sha256: true,
  uploadedByEmployeeId: true,
  uploadedBy: { select: { firstName: true, lastName: true } },
  reviewedBy: { select: { name: true, email: true } },
} as const;

function toRow(r: {
  id: string;
  workDate: Date;
  uploadedAt: Date;
  dayTotalOre: number;
  note: string | null;
  status: "SUBMITTED" | "REVIEWED";
  reviewedAt: Date | null;
  sizeBytes: number;
  mimeType: string;
  sharpnessScore: number | null;
  uploadedBy: { firstName: string; lastName: string };
  reviewedBy: { name: string | null; email: string } | null;
}, flags: { superseded: boolean; correction: boolean } = { superseded: false, correction: false }): ClosingRow {
  return {
    id: r.id,
    workDate: dbDateToString(r.workDate),
    uploadedAt: r.uploadedAt,
    employeeName: fullName(r.uploadedBy),
    dayTotalOre: r.dayTotalOre,
    note: r.note,
    status: r.status,
    reviewedAt: r.reviewedAt,
    reviewedByName: r.reviewedBy ? (r.reviewedBy.name ?? r.reviewedBy.email) : null,
    sizeBytes: r.sizeBytes,
    mimeType: r.mimeType,
    blurry: isBlurry(r.sharpnessScore),
    ...flags,
  };
}

type ClosingRecord = Parameters<typeof toRow>[0] & { sha256: string; uploadedByEmployeeId: string };

/** Rader sorterade dag för dag, senast inskickade först: markerar ersatta avslut och rättelser (samma bild, ny summa). */
function withFlags<T extends { workDate: Date; sha256: string }>(rows: readonly T[]): { row: T; superseded: boolean; correction: boolean }[] {
  return rows.map((r) => {
    const sameDay = rows.filter((o) => o.workDate.getTime() === r.workDate.getTime());
    const pos = sameDay.indexOf(r);
    return { row: r, superseded: pos > 0, correction: sameDay.slice(pos + 1).some((o) => o.sha256 === r.sha256) };
  });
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
  // Alla dagens avslut hämtas alltid: vilket som gäller (senast inskickade) avgörs bland alla, och först därefter filtreras på person.
  const rows = await db.dailyClosing.findMany({
    where: { workDate: { gte: first, lt: firstOfNext } },
    select: closingSelect,
    orderBy: [{ workDate: "desc" }, { uploadedAt: "desc" }],
  });
  const flagged = withFlags<ClosingRecord>(rows).map((f) => ({ employeeId: f.row.uploadedByEmployeeId, closing: toRow(f.row, { superseded: f.superseded, correction: f.correction }) }));
  const byDate = new Map<string, ClosingRow[]>();
  for (const { closing } of flagged) byDate.set(closing.workDate, [...(byDate.get(closing.workDate) ?? []), closing]);
  const shown = input.employeeId ? flagged.filter((f) => f.employeeId === input.employeeId).map((f) => f.closing) : flagged.map((f) => f.closing);
  const shownByDate = new Map<string, ClosingRow[]>();
  for (const c of shown) shownByDate.set(c.workDate, [...(shownByDate.get(c.workDate) ?? []), c]);
  const days: ClosingDay[] = [...shownByDate.entries()].map(([date, closings]) => ({ date, closings, dayTotalOre: byDate.get(date)![0].dayTotalOre }));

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
    // Med personfilter räknas bara dagar där personens avslut är det som gäller (ingen ersatt summa räknas).
    monthTotalOre: days.reduce((n, d) => n + (d.closings.some((c) => !c.superseded) ? d.dayTotalOre : 0), 0),
    newCount: shown.filter((c) => c.status === "SUBMITTED").length,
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
  return rows.map((r) => toRow(r));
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
  return { bytes: await storage.get(c.storageKey), mimeType: c.mimeType, filename: `dagsavslut-${dbDateToString(c.workDate)}.${ext}` };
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
