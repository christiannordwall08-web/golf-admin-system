"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePermission, toActor } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError, UnauthenticatedError } from "@/server/errors";
import { createPersonAccount } from "@/server/services/accounts";
import { type PersonFormValues, parsePersonForm } from "./person-form";

/** Server Action för Admins personalhantering. Behörighet kontrolleras först, reglerna ligger i tjänsten. */
export type NewPersonState = {
  error?: string;
  ok?: string;
  code?: string;
  name?: string;
  email?: string;
  /** Vid fel: det som skrevs, så att formuläret inte töms. */
  values?: Partial<PersonFormValues>;
};

/** Skapar en person med inloggning (Golfshop, Bollplockare eller båda, och/eller administratör). Alla administratörer får göra det. */
export async function createPersonAction(_prev: NewPersonState, formData: FormData): Promise<NewPersonState> {
  const form = parsePersonForm(formData);
  if (!form.ok) return { error: "Fyll i namn, e-postadress och välj hur personen får lön.", values: form.values };
  const v = form.values;

  let code: string;
  try {
    const s = await requirePermission("employees:write");
    if (s.context !== "ADMIN") throw new UnauthenticatedError();
    ({ code } = await createPersonAccount(getDb(), toActor(s), v));
  } catch (e) {
    if (e instanceof UnauthenticatedError) redirect("/login");
    if (e instanceof AppError) return { error: e.message, values: v };
    throw e;
  }
  revalidatePath("/admin/personal");
  return {
    ok: "Kontot är skapat. Skriv ner koden nu, den visas bara en gång.",
    code,
    name: `${v.firstName.trim()} ${v.lastName.trim()}`.trim(),
    email: v.email.trim().toLowerCase(),
  };
}
