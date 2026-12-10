"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isChatBasePath } from "@/domain/chat";
import { isPathAllowedForContext } from "@/domain/roles";
import { mustSetUpTwoFactor, requireUser } from "@/server/auth/current-user";
import { chatViewer } from "@/server/chat-viewer";
import { getDb } from "@/server/db";
import { AppError, ValidationError } from "@/server/errors";
import { deleteMessage, openDirect, sendMessage, setPinned } from "@/server/services/chat";

/** `sentAt` sätts när meddelandet gått iväg (då töms fältet). Vid fel behålls det man skrivit. */
export type ChatState = { error?: string; sentAt?: number };

const text = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");

/** Chattens sida i den inloggades panel (aldrig en adress från klienten som inte hör till sessionen). */
async function context(formData: FormData) {
  const session = await requireUser();
  // En administratör som måste slå på tvåfaktor når bara Mitt konto, även via Server Actions (chattsidan är redan spärrad).
  if (mustSetUpTwoFactor(session)) redirect("/admin/konto");
  const base = text(formData, "base");
  if (!isChatBasePath(base) || !isPathAllowedForContext(session.context, base)) throw new ValidationError("Ogiltig sida.");
  return { session, viewer: chatViewer(session), base };
}

async function attempt(work: () => Promise<void>): Promise<ChatState> {
  try {
    await work();
    return { sentAt: Date.now() };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

export async function sendChatAction(_prev: ChatState, formData: FormData): Promise<ChatState> {
  return attempt(async () => {
    const { viewer, base } = await context(formData);
    await sendMessage(getDb(), viewer, text(formData, "channelId"), text(formData, "body"));
    revalidatePath(base);
  });
}

export async function deleteChatMessageAction(formData: FormData): Promise<void> {
  const { viewer, base } = await context(formData);
  await deleteMessage(getDb(), viewer, text(formData, "messageId")).catch((e) => {
    if (!(e instanceof AppError)) throw e;
  });
  revalidatePath(base);
}

export async function pinChatMessageAction(formData: FormData): Promise<void> {
  const { viewer, base } = await context(formData);
  await setPinned(getDb(), viewer, text(formData, "messageId"), text(formData, "pin") === "1").catch((e) => {
    if (!(e instanceof AppError)) throw e;
  });
  revalidatePath(base);
}

export async function startDirectChatAction(formData: FormData): Promise<void> {
  const { viewer, base } = await context(formData);
  const id = await openDirect(getDb(), viewer, text(formData, "userId"));
  redirect(`${base}?k=${encodeURIComponent(id)}`);
}
