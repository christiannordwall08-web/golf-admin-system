import type { Metadata } from "next";
import { SectionTabs, swapTabs } from "@/components/layout/section-tabs";
import { EmployeeOpenShiftsPage } from "@/components/open-shifts/employee-open-shifts";
import { requireEmployeeArea, toActor } from "@/server/auth/current-user";

export const metadata: Metadata = { title: "Lediga pass" };

export default async function Page({ searchParams }: { searchParams: Promise<{ klart?: string; fel?: string }> }) {
  const { session } = await requireEmployeeArea("GOLFSHOP");
  return (
    <>
      <SectionTabs tabs={swapTabs("golfshop")} active="/golfshop/lediga-pass" />
      <EmployeeOpenShiftsPage actor={toActor(session)} category="GOLFSHOP" searchParams={await searchParams} />
    </>
  );
}
