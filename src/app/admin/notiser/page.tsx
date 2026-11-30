import type { Metadata } from "next";
import { NotificationsPage } from "@/components/notifications/notifications-page";
import { requireAdminArea } from "@/server/auth/current-user";

export const metadata: Metadata = { title: "Notiser" };

export default async function Page({ searchParams }: { searchParams: Promise<{ visa?: string }> }) {
  const session = await requireAdminArea();
  const { visa } = await searchParams;
  return <NotificationsPage userId={session.user.id} basePath="/admin/notiser" important={visa === "viktiga"} />;
}
