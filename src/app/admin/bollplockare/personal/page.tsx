import { redirect } from "next/navigation";
import { requireAdminArea } from "@/server/auth/current-user";

/** Gammal adress: bollplockarnas konton hanteras under Personal, som alla andra. Gamla länkar och bokmärken leds dit. */
export default async function Page(): Promise<never> {
  await requireAdminArea();
  redirect("/admin/personal");
}
