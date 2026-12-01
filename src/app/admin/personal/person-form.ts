import { z } from "zod";
import type { WorkCategory } from "@/domain/roles";
import type { PayMode } from "@/server/services/accounts";

/** Det formuläret skickar för en ny person. Används både av Server Action och formuläret (för att behålla ifyllda värden vid fel). */
export type PersonFormValues = {
  firstName: string;
  lastName: string;
  email: string;
  workplaces: WorkCategory[];
  pay: PayMode;
  hourlyRateKr: string;
  isAdmin: boolean;
  receivesDailyClosings: boolean;
};

const schema = z.object({
  firstName: z.string(),
  lastName: z.string(),
  email: z.string(),
  pay: z.enum(["HOURLY", "FIXED", "NONE"]),
  // Fältet är avstängt (och skickas då inte alls) när personen inte har timlön.
  hourlyRateKr: z.string().optional(),
});

/** Läser formuläret. Avstängda eller icke ikryssade fält saknas i FormData, vilket här betyder "tomt" respektive "nej". */
export function parsePersonForm(formData: FormData): { ok: true; values: PersonFormValues } | { ok: false; values: Partial<PersonFormValues> } {
  const workplaces = formData.getAll("workplace").filter((w): w is WorkCategory => w === "GOLFSHOP" || w === "BOLLPLOCKARE");
  const isAdmin = formData.get("isAdmin") === "on";
  const receivesDailyClosings = formData.get("receivesDailyClosings") === "on";
  const p = schema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { ok: false, values: { workplaces, isAdmin, receivesDailyClosings } };
  return { ok: true, values: { ...p.data, hourlyRateKr: p.data.hourlyRateKr ?? "", workplaces, isAdmin, receivesDailyClosings } };
}
