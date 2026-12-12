"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError, UnauthenticatedError, ValidationError } from "@/server/errors";
import { decideOvertimeRequest } from "@/server/services/overtime";
import { addPayrollAdjustment } from "@/server/services/payroll-adjustments";
import { updateTimeRules } from "@/server/services/time-rules";
import { approveAllCleanEntries, lockPayrollMonth, payrollMonthRange, reopenPayrollMonth, resolveShiftWithoutTime } from "@/server/services/payroll";

/** Server Actions för månadens arbetstid: hämta Golfshops tid från schemat, massgodkänna, låsa och öppna igen. */
export type MonthState = { ok?: string; error?: string };

const field = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");

function parseMonth(formData: FormData): { year: number; month: number } {
  const m = /^(\d{4})-(\d{2})$/.exec(field(formData, "m"));
  if (!m) throw new ValidationError("Ogiltig månad.");
  return { year: Number(m[1]), month: Number(m[2]) };
}

async function run(permission: "worktime:approve" | "payroll:approve" | "overtime:decide", work: (actor: ReturnType<typeof toActor>) => Promise<string>): Promise<MonthState> {
  try {
    const s = await requirePermission(permission);
    if (s.context !== "ADMIN") throw new UnauthenticatedError();
    const ok = await work(toActor(s));
    revalidatePath("/admin/rapporter");
    revalidatePath("/admin");
    return { ok };
  } catch (e) {
    if (e instanceof UnauthenticatedError) redirect("/login");
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

export async function approveCleanAction(_prev: MonthState, formData: FormData): Promise<MonthState> {
  return run("worktime:approve", async (actor) => {
    const { year, month } = parseMonth(formData);
    const { first, last } = payrollMonthRange(year, month);
    const r = await approveAllCleanEntries(getDb(), actor, { from: first, to: last });
    if (r.approved === 0 && r.leftForReview === 0) return "Det finns inget att godkänna just nu.";
    const parts = [];
    if (r.approved > 0) parts.push(`${r.approved} ${r.approved === 1 ? "tid godkändes" : "tider godkändes"}.`);
    if (r.leftForReview > 0) parts.push(`${r.leftForReview} ${r.leftForReview === 1 ? "tid behöver" : "tider behöver"} du granska själv.`);
    return parts.join(" ");
  });
}

/** Ett pass utan tid: Admin lägger till start och slut, eller säger att personen inte jobbade. Tiden som läggs in måste sedan godkännas som annan tid. */
export async function addMissingTimeAction(_prev: MonthState, formData: FormData): Promise<MonthState> {
  return run("worktime:approve", async (actor) => {
    const didNotWork = field(formData, "didNotWork") === "on";
    const r = await resolveShiftWithoutTime(getDb(), actor, { shiftId: field(formData, "shiftId"), didNotWork, startTime: field(formData, "startTime"), endTime: field(formData, "endTime") });
    return r.result === "NOT_WORKED" ? "Klart. Passet är markerat som att personen inte jobbade, och ger ingen tid." : `Godkänt: ${Math.floor(r.minutes / 60)} h ${r.minutes % 60} min är inlagda och godkända.`;
  });
}

export async function lockMonthAction(_prev: MonthState, formData: FormData): Promise<MonthState> {
  return run("payroll:approve", async (actor) => {
    const r = await lockPayrollMonth(getDb(), actor, parseMonth(formData));
    return `Månaden är låst. Löneunderlaget (${r.lines} rader) är klart att ladda ner.`;
  });
}

export async function reopenMonthAction(_prev: MonthState, formData: FormData): Promise<MonthState> {
  return run("payroll:approve", async (actor) => {
    await reopenPayrollMonth(getDb(), actor, { ...parseMonth(formData), reason: field(formData, "reason") });
    return "Månaden är öppen igen. Det frysta underlaget är raderat och byggs om vid nästa låsning.";
  });
}

export async function addAdjustmentAction(_prev: MonthState, formData: FormData): Promise<MonthState> {
  return run("payroll:approve", async (actor) => {
    const { year, month } = parseMonth(formData);
    const minutes = Number(field(formData, "minutes").replace(",", "."));
    const sign = field(formData, "sign") === "minus" ? -1 : 1;
    if (!Number.isFinite(minutes)) throw new ValidationError("Ange antal minuter.");
    const r = await addPayrollAdjustment(getDb(), actor, { year, month, employeeId: field(formData, "employeeId"), minutesDelta: sign * Math.round(minutes), date: field(formData, "date") || undefined, reason: field(formData, "reason") });
    return `Justeringen är sparad för ${r.employeeName}: ${r.minutesDelta > 0 ? "+" : "−"}${Math.abs(r.minutesDelta)} min. Den syns i månadens rapport och exporten, och personen har fått en notis.`;
  });
}

/** Admin svarar på en rapport om extra tid. Ett nej kräver en kort anledning (kontrolleras i tjänsten). */
export async function decideOvertimeAction(_prev: MonthState, formData: FormData): Promise<MonthState> {
  return run("overtime:decide", async (actor) => {
    const approve = field(formData, "decision") === "approve";
    await decideOvertimeRequest(getDb(), actor, field(formData, "id"), { approve, comment: field(formData, "comment") });
    return approve ? "Godkänt. Tiden är tillagd och personen har fått en notis." : "Nekat. Personen har fått en notis med din anledning.";
  });
}

export async function updateTimeRulesAction(_prev: MonthState, formData: FormData): Promise<MonthState> {
  return run("worktime:approve", async (actor) => {
    const hours = Number(field(formData, "afterHours").replace(",", "."));
    const minutes = Number(field(formData, "breakMinutes").replace(",", "."));
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) throw new ValidationError("Ange siffror.");
    const r = await updateTimeRules(getDb(), actor, { breakAfterMinutes: Math.round(hours * 60), breakMinutes: Math.round(minutes) });
    return r.breakMinutes === 0 ? "Ingen automatisk rast dras av längre. Redan registrerad tid är oförändrad." : `Sparat: pass på minst ${r.breakAfterMinutes / 60} timmar får ${r.breakMinutes} minuters rast avdragen. Gäller pass som registreras från nu, redan registrerad tid är oförändrad.`;
  });
}
