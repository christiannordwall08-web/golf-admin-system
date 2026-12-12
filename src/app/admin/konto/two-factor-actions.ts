"use server";

import { revalidatePath } from "next/cache";
import { requireAdminArea } from "@/server/auth/current-user";
import { MissingAppSecretError } from "@/server/auth/totp";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import {
  cancelTwoFactorSetup,
  confirmTwoFactorSetup,
  disableTwoFactor,
  regenerateRecoveryCodes,
  startTwoFactorSetup,
} from "@/server/services/two-factor";

export type TwoFactorState = { error?: string; ok?: string; recoveryCodes?: string[] };

const text = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string).slice(0, 200) : "");

async function run(fn: (userId: string) => Promise<TwoFactorState>): Promise<TwoFactorState> {
  const session = await requireAdminArea({ allowWithoutTwoFactor: true }); // åtgärderna som slår på tvåfaktor får inte kräva den
  try {
    const r = await fn(session.user.id);
    revalidatePath("/admin/konto");
    return r;
  } catch (e) {
    if (e instanceof AppError || e instanceof MissingAppSecretError) return { error: e.message };
    throw e;
  }
}

export async function startTwoFactorAction(_prev: TwoFactorState, formData: FormData): Promise<TwoFactorState> {
  return run(async (id) => {
    await startTwoFactorSetup(getDb(), id, text(formData, "password"));
    return {};
  });
}

export async function confirmTwoFactorAction(_prev: TwoFactorState, formData: FormData): Promise<TwoFactorState> {
  return run(async (id) => ({ recoveryCodes: (await confirmTwoFactorSetup(getDb(), id, text(formData, "code"))).recoveryCodes }));
}

export async function cancelTwoFactorAction(): Promise<TwoFactorState> {
  return run(async (id) => {
    await cancelTwoFactorSetup(getDb(), id);
    return {};
  });
}

export async function disableTwoFactorAction(_prev: TwoFactorState, formData: FormData): Promise<TwoFactorState> {
  return run(async (id) => {
    await disableTwoFactor(getDb(), id, { password: text(formData, "password"), code: text(formData, "code") });
    return { ok: "Tvåfaktor är avstängd." };
  });
}

export async function regenerateCodesAction(_prev: TwoFactorState, formData: FormData): Promise<TwoFactorState> {
  return run(async (id) => ({ recoveryCodes: (await regenerateRecoveryCodes(getDb(), id, { password: text(formData, "password"), code: text(formData, "code") })).recoveryCodes }));
}
