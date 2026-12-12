import type { Metadata } from "next";
import { SwapDetailPage } from "@/components/swaps/swap-pages";
import { requireEmployeeArea, toActor } from "@/server/auth/current-user";

export const metadata: Metadata = { title: "Passbyte" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ fel?: string }> }) {
  const { session } = await requireEmployeeArea("GOLFSHOP");
  const sp = await searchParams;
  const notice = sp.fel ? { tone: "danger" as const, text: sp.fel.slice(0, 300) } : undefined;
  return <SwapDetailPage actor={toActor(session)} id={(await params).id} category="GOLFSHOP" backHref="/golfshop/byten" notice={notice} />;
}
