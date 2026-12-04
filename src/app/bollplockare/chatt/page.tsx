import type { Metadata } from "next";
import { ChatPage } from "@/components/chat/chat-page";
import { requireEmployeeArea } from "@/server/auth/current-user";
import { chatViewer } from "@/server/chat-viewer";

export const metadata: Metadata = { title: "Chatt" };

export default async function Page({ searchParams }: { searchParams: Promise<{ k?: string }> }) {
  const { session } = await requireEmployeeArea("BOLLPLOCKARE");
  return <ChatPage viewer={chatViewer(session)} base="/bollplockare/chatt" selected={(await searchParams).k} />;
}
