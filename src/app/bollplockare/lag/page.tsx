import type { Metadata } from "next";
import { SectionTabs, scheduleTabs } from "@/components/layout/section-tabs";
import { TeamSchedule } from "@/components/employee/pages";

export const metadata: Metadata = { title: "Vem jobbar" };

export default function Page({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  return (
    <>
      <SectionTabs tabs={scheduleTabs("bollplockare")} active="/bollplockare/lag" />
      <TeamSchedule category="BOLLPLOCKARE" searchParams={searchParams} />
    </>
  );
}
