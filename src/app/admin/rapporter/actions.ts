"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError, UnauthenticatedError, ValidationError } from "@/server/errors";
import { addPayrollAdjustment } from "@/server/services/payroll-adjustments";
import { approveAllCleanEntries, lockPayrollMonth, payrollMonthRange, registerScheduledTime, reopenPayrollMonth } from "@/server/services/payroll";

/** Server Actions för månadens arbetstid: hämta Golfshops tid från schemat, massgodkänna, låsa och öppna igen. */
export type MonthState = { ok?: string; error?: string };

const field = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");

function parseMonth(formData: FormData): { year: number; month: number } {
  const m = /^(\d{4})-(\d{2})$/.exec(field(formData, "m"));
  if (!m) throw new ValidationError("Ogiltig månad.");
  return { year: Number(m[1]), month: Number(m[2]) };
}

async function run(permission: "worktime:approve" | "payroll:approve", work: (actor: ReturnType<typeof toActor>) => Promise<string>): Promise<MonthState> {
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

export async function registerScheduledAction(_prev: MonthState, formData: FormData): Promise<MonthState> {
  return run("worktime:approve", async (actor) => {
    const { year, month } = parseMonth(formData);
    const { first, last } = payrollMonthRange(year, month);
    const r = await registerScheduledTime(getDb(), actor, { from: first, to: last });
    if (r.skippedLocked > 0) return `Månaden är låst, ${r.skippedLocked} pass hoppades över.`;
    return r.created > 0 ? `${r.created} Golfshop-pass fick en registrering att godkänna.` : "Inga nya avslutade Golfshop-pass att hämta.";
  });
}

export async function approveCleanAction(_prev: MonthState, formData: FormData): Promise<MonthState> {
  return run("worktime:approve", async (actor) => {
    const { year, month } = parseMonth(formData);
    const { first, last } = payrollMonthRange(year, month);
    const r = await approveAllCleanEntries(getDb(), actor, { from: first, to: last });
    if (r.approved === 0 && r.leftForReview === 0) return "Inget att godkänna.";
    return `${r.approved} registreringar godkändes.${r.leftForReview > 0 ? ` ${r.leftForReview} kräver granskning och lämnades kvar.` : ""}`;
  });
}

export async function lockMonthAction(_prev: MonthState, formData: FormData): Promise<MonthState> {
  return run("payroll:approve", async (actor) => {
    const r = await lockPayrollMonth(getDb(), actor, parseMonth(formData));
    return `Månaden är låst: ${r.lines} rader i löneunderlaget. Inga ändringar går att göra utan att öppna månaden igen.`;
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
