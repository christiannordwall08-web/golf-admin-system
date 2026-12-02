import type { Metadata } from "next";
import { ChatPage } from "@/components/chat/chat-page";
import { requireCombinedEmployeeArea } from "@/server/auth/current-user";
import { chatViewer } from "@/server/chat-viewer";

export const metadata: Metadata = { title: "Chatt" };

export default async function Page({ searchParams }: { searchParams: Promise<{ k?: string }> }) {
  const session = await requireCombinedEmployeeArea();
  return <ChatPage viewer={chatViewer(session)} base="/anstalld/chatt" selected={(await searchParams).k} />;
}
