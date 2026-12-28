import type { Metadata } from "next";
import { TimeOffPage } from "@/components/time-off/page";

export const metadata: Metadata = { title: "Ledighet och önskemål" };

export default function Page() {
  return <TimeOffPage category="BOLLPLOCKARE" />;
}
