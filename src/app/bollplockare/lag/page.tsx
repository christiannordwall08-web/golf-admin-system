import type { Metadata } from "next";
import { TeamSchedule } from "@/components/employee/pages";

export const metadata: Metadata = { title: "Vem jobbar" };

export default function Page({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  return <TeamSchedule category="BOLLPLOCKARE" searchParams={searchParams} />;
}
