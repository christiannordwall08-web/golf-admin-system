import { PDFDocument, type PDFFont, type PDFPage, StandardFonts, degrees, rgb } from "pdf-lib";
import { detectImage, jpegOrientation, sanitizeJpeg } from "@/domain/daily-closing";
import { formatSek } from "@/domain/money";
import { type ReportPeriod, datesInPeriod } from "@/domain/report-period";
import { can } from "@/domain/roles";
import { dateStringToDbDate, dayBounds, dbDateToString, formatTime, stockholmDateOf } from "@/domain/time";
import { isBlurry } from "@/domain/image-sharpness";
import { writeAudit } from "@/server/audit";
import type { DbClient, PrismaClient } from "@/server/db-client";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { wrapText, pdfSafe } from "@/server/pdf/text";
import { fullName } from "@/server/queries/mappers";
import type { FileStorage } from "@/server/storage/file-storage";
import { buildXlsx } from "@/server/xlsx";
import type { Actor } from "./daily-closing";

/**
 * Redovisningsunderlag för dagsavslut: en PDF per avslut, och ett paket per vecka eller månad (PDF med alla bilder +
 * Excel) som laddas ner och skickas till redovisningsfirman. Inget skickas automatiskt ut ur systemet.
 * Dagens summa är den senast inskickade för dagen (samma regel som i appen).
 */
export type ExportClosing = {
  id: string;
  workDate: string;
  uploadedAt: Date;
  employeeName: string;
  dayTotalOre: number;
  /** Uppdelning och moms ur kvittot (null = inte angivet). Se DailyClosing i prisma/schema/closing.prisma. */
  shopSalesOre: number | null;
  rangeSalesOre: number | null;
  vatOre: number | null;
  note: string | null;
  reviewed: boolean;
  reviewedByName: string | null;
  blurry: boolean;
  sha256: string;
  storageKey: string;
  /** Ersatt av en senare inskickning samma dag. */
  superseded: boolean;
};

export type ClosingsPeriodData = {
  period: ReportPeriod;
  closings: ExportClosing[];
  days: { date: string; totalOre: number | null; shopOre: number | null; rangeOre: number | null; vatOre: number | null; closings: number; missing: boolean }[];
  totalOre: number;
  missingDates: string[];
  blurryCount: number;
  unreviewedCount: number;
};

const select = {
  id: true, workDate: true, uploadedAt: true, dayTotalOre: true, shopSalesOre: true, rangeSalesOre: true, vatOre: true, note: true, status: true, sha256: true, storageKey: true, sharpnessScore: true,
  uploadedBy: { select: { firstName: true, lastName: true, userId: true } },
  reviewedBy: { select: { name: true, email: true } },
} as const;

type Row = {
  id: string; workDate: Date; uploadedAt: Date; dayTotalOre: number; shopSalesOre: number | null; rangeSalesOre: number | null; vatOre: number | null; note: string | null; status: "SUBMITTED" | "REVIEWED"; sha256: string; storageKey: string; sharpnessScore: number | null;
  uploadedBy: { firstName: string; lastName: string; userId: string | null }; reviewedBy: { name: string | null; email: string } | null;
};

function toExport(r: Row, superseded: boolean): ExportClosing {
  return {
    id: r.id, workDate: dbDateToString(r.workDate), uploadedAt: r.uploadedAt, employeeName: fullName(r.uploadedBy), dayTotalOre: r.dayTotalOre, shopSalesOre: r.shopSalesOre, rangeSalesOre: r.rangeSalesOre, vatOre: r.vatOre, note: r.note,
    reviewed: r.status === "REVIEWED", reviewedByName: r.reviewedBy ? (r.reviewedBy.name ?? r.reviewedBy.email) : null, blurry: isBlurry(r.sharpnessScore),
    sha256: r.sha256, storageKey: r.storageKey, superseded,
  };
}

/** Alla avslut i perioden, dag för dag, med saknade dagar (passerade dagar då golfshopen hade publicerade pass). */
export async function getClosingsForPeriod(db: DbClient, actor: Actor, period: ReportPeriod, now = new Date()): Promise<ClosingsPeriodData> {
  if (!can(actor.role, "dailyclosing:read:all")) throw new ForbiddenError();
  const rows: Row[] = await db.dailyClosing.findMany({
    where: { workDate: { gte: dateStringToDbDate(period.from), lte: dateStringToDbDate(period.to) } },
    select,
    orderBy: [{ workDate: "asc" }, { uploadedAt: "desc" }],
  });
  const seen = new Set<string>();
  const closings = rows.map((r) => {
    const d = dbDateToString(r.workDate);
    const superseded = seen.has(d);
    seen.add(d);
    return toExport(r, superseded);
  });
  const shiftDays = new Set(
    (await db.shift.findMany({
      where: { category: "GOLFSHOP", workStatus: { not: "CANCELLED" }, publicationStatus: "PUBLISHED", startsAt: { gte: dayBounds(period.from).start, lt: dayBounds(period.to).end } },
      select: { localDate: true },
      distinct: ["localDate"],
    })).map((s) => dbDateToString(s.localDate)),
  );
  const today = stockholmDateOf(now);
  const days = datesInPeriod(period).map((date) => {
    const of = closings.filter((c) => c.workDate === date);
    const latest = of.find((c) => !c.superseded);
    return { date, totalOre: latest?.dayTotalOre ?? null, shopOre: latest?.shopSalesOre ?? null, rangeOre: latest?.rangeSalesOre ?? null, vatOre: latest?.vatOre ?? null, closings: of.length, missing: !latest && date < today && shiftDays.has(date) };
  });
  return {
    period,
    closings,
    days,
    totalOre: days.reduce((n, d) => n + (d.totalOre ?? 0), 0),
    missingDates: days.filter((d) => d.missing).map((d) => d.date),
    blurryCount: closings.filter((c) => c.blurry && !c.superseded).length,
    unreviewedCount: closings.filter((c) => !c.reviewed && !c.superseded).length,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------------------------------------------------

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 48;
const INK = rgb(0.11, 0.13, 0.12);
const MUTED = rgb(0.42, 0.45, 0.43);
const BRAND = rgb(0.137, 0.353, 0.239);
const WARN = rgb(0.7, 0.35, 0.05);

type Fonts = { regular: PDFFont; bold: PDFFont };

function text(page: PDFPage, s: string, x: number, y: number, font: PDFFont, size: number, color = INK) {
  page.drawText(pdfSafe(s), { x, y, font, size, color });
}

function header(page: PDFPage, fonts: Fonts, title: string, subtitle: string) {
  const [, h] = A4;
  text(page, "Golfcenter Danderyd", MARGIN, h - MARGIN, fonts.bold, 10, BRAND);
  text(page, title, MARGIN, h - MARGIN - 26, fonts.bold, 20);
  text(page, subtitle, MARGIN, h - MARGIN - 44, fonts.regular, 10, MUTED);
  page.drawLine({ start: { x: MARGIN, y: h - MARGIN - 56 }, end: { x: A4[0] - MARGIN, y: h - MARGIN - 56 }, thickness: 0.5, color: MUTED });
  return h - MARGIN - 80;
}

function footer(page: PDFPage, fonts: Fonts, generated: string, n: number, total: number) {
  text(page, generated, MARGIN, 28, fonts.regular, 8, MUTED);
  const label = `Sida ${n} av ${total}`;
  text(page, label, A4[0] - MARGIN - fonts.regular.widthOfTextAtSize(label, 8), 28, fonts.regular, 8, MUTED);
}

/** Varför bilden inte finns på sidan (null = den ska bäddas in). */
type ImageOmission = "SUPERSEDED" | "BUDGET" | null;

/**
 * En sida för ett avslut: uppgifterna och bilden (JPEG/PNG bäddas in; WebP kan inte bäddas in i PDF och anges i text).
 * JPEG rensas på metadata (även äldre bilder som sparades före rensningen) och vrids enligt EXIF-orienteringen,
 * eftersom PDF inte läser den.
 */
async function closingPage(doc: PDFDocument, fonts: Fonts, c: ExportClosing, image: Uint8Array | null, omitted: ImageOmission = null) {
  const page = doc.addPage(A4);
  let y = header(page, fonts, `Dagsavslut ${c.workDate}`, `Inskickat av ${c.employeeName} ${stockholmDateOf(c.uploadedAt)} kl. ${formatTime(c.uploadedAt)}`);
  const facts: [string, string][] = [
    ["Dagens summa", formatSek(c.dayTotalOre)],
    ["Status", c.reviewed ? `Granskat${c.reviewedByName ? ` av ${c.reviewedByName}` : ""}` : "Inte granskat"],
    ...(c.superseded ? ([["Obs", "Ersatt av en senare inskickning samma dag (räknas inte i summan)"]] as [string, string][]) : []),
    ...(c.blurry ? ([["Bildkontroll", "Bilden kan vara suddig. Kontrollera siffrorna mot kassan."]] as [string, string][]) : []),
    ...(c.note ? ([["Kommentar", c.note]] as [string, string][]) : []),
    ["Kontrollsumma", c.sha256.slice(0, 16)],
  ];
  for (const [k, v] of facts) {
    text(page, k, MARGIN, y, fonts.bold, 10, k === "Bildkontroll" ? WARN : INK);
    const lines = wrapText(v, A4[0] - 2 * MARGIN - 110, (s) => fonts.regular.widthOfTextAtSize(s, 10));
    lines.forEach((l, i) => text(page, l, MARGIN + 110, y - i * 13, fonts.regular, 10));
    y -= 13 * lines.length + 6;
  }
  y -= 8;
  if (omitted) {
    const why = omitted === "SUPERSEDED" ? "Bilden för ett ersatt avslut tas inte med i paketet. Den finns i appen." : "Paketet blev för stort för fler bilder. Bilden finns i appen, eller hämta PDF:en för avslutet.";
    text(page, why, MARGIN, y - 12, fonts.regular, 10, MUTED);
    return;
  }
  const kind = image ? detectImage(image) : null;
  const jpeg = image && kind?.mime === "image/jpeg" ? (sanitizeJpeg(image) ?? image) : null;
  const img = image && kind && kind.mime !== "image/webp" ? await (jpeg ? doc.embedJpg(jpeg) : doc.embedPng(image)).catch(() => null) : null;
  if (img) {
    // Orientering 5–8 betyder att bilden ska vridas en kvarts varv (då byter bredd och höjd plats). Spegling (2, 4, 5, 7) ignoreras.
    const o = jpeg ? jpegOrientation(jpeg) : 1;
    const quarter = o >= 5;
    const dispW = quarter ? img.height : img.width;
    const dispH = quarter ? img.width : img.height;
    const maxW = A4[0] - 2 * MARGIN;
    const maxH = y - 50;
    const scale = Math.min(maxW / dispW, maxH / dispH, 1);
    const w = img.width * scale;
    const h = img.height * scale;
    const bottom = y - dispH * scale;
    // pdf-lib vrider runt bildens nedre vänstra hörn (moturs för positiva grader).
    if (o === 6 || o === 5) page.drawImage(img, { x: MARGIN, y: bottom + w, width: w, height: h, rotate: degrees(-90) });
    else if (o === 8 || o === 7) page.drawImage(img, { x: MARGIN + h, y: bottom, width: w, height: h, rotate: degrees(90) });
    else if (o === 3 || o === 4) page.drawImage(img, { x: MARGIN + w, y: bottom + h, width: w, height: h, rotate: degrees(180) });
    else page.drawImage(img, { x: MARGIN, y: bottom, width: w, height: h });
  } else {
    const why = !image ? "Bilden kunde inte läsas." : kind?.mime === "image/webp" ? "Bilden är i WebP-format och kan inte visas i PDF. Ladda ner den i appen." : "Bilden kunde inte bäddas in. Ladda ner den i appen.";
    text(page, why, MARGIN, y - 12, fonts.regular, 10, WARN);
  }
}

/**
 * Högsta sammanlagda bildstorlek i ett periodpaket. Paketet byggs i minnet och ska gå att mejla; nya bilder skalas ned i
 * webbläsaren (cirka 1 MB), men äldre bilder kan vara upp till 10 MB styck. Bilder utöver gränsen ersätts med en hänvisning.
 */
export const MAX_PERIOD_PDF_IMAGE_BYTES = 60 * 1024 * 1024;

async function newDoc(title: string): Promise<{ doc: PDFDocument; fonts: Fonts }> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(title));
  doc.setAuthor("Golf Admin");
  doc.setProducer("Golf Admin");
  doc.setCreator("Golf Admin");
  return { doc, fonts: { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) } };
}

function finish(doc: PDFDocument, fonts: Fonts, generated: string) {
  const pages = doc.getPages();
  pages.forEach((p, i) => footer(p, fonts, generated, i + 1, pages.length));
}

/** PDF för ett avslut. Admin och personen som skickade in det får hämta den (samma regel som för bilden). */
export async function buildClosingPdf(db: DbClient, storage: FileStorage, actor: Actor, id: string, now = new Date()): Promise<{ pdf: Uint8Array; filename: string }> {
  const r: Row | null = await db.dailyClosing.findUnique({ where: { id }, select });
  if (!r || !(can(actor.role, "dailyclosing:read:all") || r.uploadedBy.userId === actor.id)) throw new NotFoundError("Dagsavslutet finns inte.");
  const later = await db.dailyClosing.count({ where: { workDate: r.workDate, uploadedAt: { gt: r.uploadedAt } } });
  const c = toExport(r, later > 0);
  const { doc, fonts } = await newDoc(`Dagsavslut ${c.workDate}`);
  await closingPage(doc, fonts, c, await storage.get(c.storageKey).catch(() => null));
  finish(doc, fonts, `Skapad ${stockholmDateOf(now)} kl. ${formatTime(now)} i Golf Admin`);
  return { pdf: await doc.save(), filename: `dagsavslut-${c.workDate}.pdf` };
}

/** Periodens paket: en sammanställning först, sedan en sida per avslut. */
export async function buildPeriodPdf(data: ClosingsPeriodData, storage: FileStorage, now = new Date()): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc(`Dagsavslut ${data.period.label}`);
  let page = doc.addPage(A4);
  let y = header(page, fonts, `Dagsavslut · ${data.period.label}`, `${data.period.from} – ${data.period.to} · Summa ${formatSek(data.totalOre)}`);
  const cols = [MARGIN, MARGIN + 90, MARGIN + 210, MARGIN + 300];
  const row = (cells: string[], font: PDFFont, color = INK) => {
    if (y < 60) {
      page = doc.addPage(A4);
      y = A4[1] - MARGIN;
    }
    cells.forEach((c, i) => text(page, c, cols[i], y, font, 9.5, color));
    y -= 15;
  };
  row(["Datum", "Dagens summa", "Avslut", "Anmärkning"], fonts.bold);
  for (const d of data.days) {
    const latest = data.closings.find((c) => c.workDate === d.date && !c.superseded);
    const notes = [d.missing ? "SAKNAS" : "", latest?.blurry ? "Kan vara suddig" : "", latest && !latest.reviewed ? "Ej granskat" : "", d.closings > 1 ? `${d.closings - 1} ersatt` : ""].filter(Boolean).join(", ");
    if (d.totalOre === null && !d.missing) continue; // stängda dagar utan pass visas inte
    row([d.date, d.totalOre === null ? "–" : formatSek(d.totalOre), String(d.closings), notes], fonts.regular, d.missing ? WARN : INK);
  }
  y -= 6;
  row(["Summa", formatSek(data.totalOre), String(data.closings.filter((c) => !c.superseded).length), ""], fonts.bold);
  if (data.missingDates.length) row([`Saknade dagar: ${data.missingDates.length}`, "", "", ""], fonts.bold, WARN);
  // Ersatta avslut får en sida med uppgifterna men ingen bild (summan räknas inte), och bilderna har en gräns i storlek.
  let imageBytes = 0;
  for (const c of data.closings) {
    if (c.superseded) {
      await closingPage(doc, fonts, c, null, "SUPERSEDED");
      continue;
    }
    const image = await storage.get(c.storageKey).catch(() => null);
    if (image && imageBytes + image.length > MAX_PERIOD_PDF_IMAGE_BYTES) {
      await closingPage(doc, fonts, c, null, "BUDGET");
      continue;
    }
    imageBytes += image?.length ?? 0;
    await closingPage(doc, fonts, c, image);
  }
  finish(doc, fonts, `Skapad ${stockholmDateOf(now)} kl. ${formatTime(now)} i Golf Admin · Dagens summa = senast inskickade avslut för dagen`);
  return doc.save();
}

/** Periodens Excel: ett blad per dag (summa) och ett med varje inskickat avslut. */
export function buildPeriodWorkbook(data: ClosingsPeriodData): Uint8Array {
  const kr = (ore: number | null) => (ore === null ? null : ore / 100);
  return buildXlsx([
    {
      name: "Summa per dag",
      rows: [
        ["Datum", "Dagens summa (kr)", "Antal inskickade", "Saknas", "Kan vara suddig", "Granskat"],
        ...data.days
          .filter((d) => d.totalOre !== null || d.missing)
          .map((d) => {
            const latest = data.closings.find((c) => c.workDate === d.date && !c.superseded);
            return [d.date, kr(d.totalOre), d.closings, d.missing ? "Ja" : "", latest?.blurry ? "Ja" : "", latest ? (latest.reviewed ? "Ja" : "Nej") : ""];
          }),
        [],
        ["Summa", kr(data.totalOre)],
      ],
      widths: [14, 20, 18, 10, 18, 12],
    },
    {
      name: "Alla avslut",
      rows: [
        ["Datum", "Inskickat", "Av", "Summa (kr)", "Räknas i summan", "Kommentar", "Granskat av", "Kan vara suddig", "Kontrollsumma"],
        ...data.closings.map((c) => [
          c.workDate, `${stockholmDateOf(c.uploadedAt)} ${formatTime(c.uploadedAt)}`, c.employeeName, kr(c.dayTotalOre), c.superseded ? "Nej (ersatt)" : "Ja",
          c.note ?? "", c.reviewedByName ?? "", c.blurry ? "Ja" : "", c.sha256.slice(0, 16),
        ]),
      ],
      widths: [12, 18, 22, 14, 16, 40, 20, 16, 20],
    },
  ]);
}

/** Loggar att ett underlag hämtats (vem, vilken period, format), utan personuppgifter. */
export async function logClosingExport(db: PrismaClient, actor: Actor, period: ReportPeriod, format: "PDF" | "XLSX", closings: number): Promise<void> {
  await writeAudit(db, { actorId: actor.id, action: "DAILY_CLOSING_EXPORTED", entityType: "DailyClosing", metadata: { format, from: period.from, to: period.to, closings } });
}
