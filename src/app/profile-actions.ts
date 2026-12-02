"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { AppError } from "@/server/errors";
import { MAX_AVATAR_BYTES, removeMyAvatar, setMyAvatar, updateMyContact } from "@/server/services/profile";
import { getStorage } from "@/server/storage/file-storage";

export type ProfileState = { ok?: string; error?: string };

const text = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");

async function run(work: (userId: string) => Promise<string>): Promise<ProfileState> {
  const session = await requireUser();
  try {
    const ok = await work(session.user.id);
    revalidatePath("/", "layout");
    return { ok };
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    throw e;
  }
}

export async function updateContactAction(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  return run(async (userId) => {
    await updateMyContact(getDb(), userId, { phone: text(formData, "phone"), emergencyContactName: text(formData, "emergencyContactName"), emergencyContactPhone: text(formData, "emergencyContactPhone") });
    return "Dina kontaktuppgifter är sparade.";
  });
}

export async function uploadAvatarAction(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const file = formData.get("avatar");
  if (!(file instanceof File) || file.size === 0) return { error: "Välj en bild." };
  if (file.size > MAX_AVATAR_BYTES) return { error: "Bilden är för stor (högst 3 MB)." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  return run(async (userId) => {
    await setMyAvatar(getDb(), getStorage(), userId, bytes);
    return "Profilbilden är uppdaterad.";
  });
}

export async function removeAvatarAction(): Promise<ProfileState> {
  return run(async (userId) => {
    await removeMyAvatar(getDb(), getStorage(), userId);
    return "Profilbilden är borttagen.";
  });
}
