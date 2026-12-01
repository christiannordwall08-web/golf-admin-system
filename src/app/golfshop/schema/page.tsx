import type { Metadata } from "next";
import { SectionTabs, scheduleTabs } from "@/components/layout/section-tabs";
import { EmployeeSchedule } from "@/components/employee/pages";

export const metadata: Metadata = { title: "Mitt schema" };

export default function Page({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  return (
    <>
      <SectionTabs tabs={scheduleTabs("golfshop")} active="/golfshop/schema" />
      <EmployeeSchedule category="GOLFSHOP" searchParams={searchParams} />
    </>
  );
}
