import type { Metadata } from "next";
import { TimeOffPage } from "@/components/time-off/page";

export const metadata: Metadata = { title: "Önskemål & ledighet" };

export default function Page() {
  return <TimeOffPage category="BOLLPLOCKARE" />;
}
