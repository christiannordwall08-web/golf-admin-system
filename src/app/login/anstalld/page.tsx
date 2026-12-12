import type { Metadata } from "next";
import { LoginPanel } from "../login-panel";

export const metadata: Metadata = { title: "Inloggning för anställda" };

/** Anställd-inloggningen: direkt till formuläret. Var man jobbar (golfshop, bollplockare eller båda) avgörs av personalregistret efter inloggningen. */
export default async function EmployeeLoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return <LoginPanel audience="EMPLOYEE" next={typeof next === "string" ? next : undefined} />;
}
