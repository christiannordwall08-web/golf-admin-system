"use client";

import { useActionState, useRef, useState, useTransition } from "react";
import { type ProfileState, removeAvatarAction, updateContactAction, uploadAvatarAction } from "@/app/profile-actions";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { SubmitButton } from "@/components/ui/submit-button";

/**
 * Skalar ned bilden till en kvadrat på 512 px och sparar som JPEG. Det tar också bort bildens metadata (t.ex. plats).
 * Null om webbläsaren inte kan läsa bilden: då skickas ingenting.
 */
async function toSquareJpeg(file: File): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const side = Math.min(bitmap.width, bitmap.height);
    const size = Math.min(512, side);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
    bitmap.close();
    return await new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/jpeg", 0.85));
  } catch {
    return null;
  }
}

function Result({ state }: { state: ProfileState }) {
  if (state.error) return <Notice tone="danger">{state.error}</Notice>;
  if (state.ok) return <Notice tone="success">{state.ok}</Notice>;
  return null;
}

export function ProfileCard({
  name,
  avatarUrl,
  contact,
}: {
  name: string;
  avatarUrl: string | null;
  /** Null för konton utan personalpost (t.ex. en ren administratör): då visas bara bilden. */
  contact: { phone: string; emergencyContactName: string; emergencyContactPhone: string } | null;
}) {
  const [avatarState, setAvatarState] = useState<ProfileState>({});
  const [removeState, removeAction] = useActionState<ProfileState, FormData>(removeAvatarAction, {});
  const [contactState, contactAction] = useActionState<ProfileState, FormData>(updateContactAction, {});
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  const onFile = (file: File | undefined) => {
    if (!file) return;
    start(async () => {
      const jpeg = await toSquareJpeg(file);
      // Originalfilen skickas aldrig: den kan innehålla var bilden togs. Servern rensar också, men här stannar den.
      if (!jpeg) {
        setAvatarState({ error: "Bilden kunde inte läsas. Prova en annan bild, eller ta en ny med kameran." });
        if (input.current) input.current.value = "";
        return;
      }
      const fd = new FormData();
      fd.set("avatar", new File([jpeg], "profil.jpg", { type: "image/jpeg" }));
      setAvatarState(await uploadAvatarAction({}, fd));
      if (input.current) input.current.value = "";
    });
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-4">
        <Avatar name={name} url={avatarUrl} size={72} />
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => input.current?.click()}>{pending ? "Laddar upp…" : avatarUrl ? "Byt bild" : "Lägg till bild"}</Button>
            {avatarUrl ? (
              <form action={removeAction}><SubmitButton variant="ghost" size="sm" pendingText="Tar bort…">Ta bort</SubmitButton></form>
            ) : null}
          </div>
          <p className="text-xs text-ink-muted">Syns för kollegor och Admin i appen. Bilden beskärs till en kvadrat.</p>
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label="Välj profilbild" onChange={(e) => onFile(e.target.files?.[0])} />
        </div>
      </div>
      <Result state={avatarState.ok || avatarState.error ? avatarState : removeState} />

      {contact ? (
        <form action={contactAction} className="flex flex-col gap-4">
          <Result state={contactState} />
          <div className="grid gap-4 sm:grid-cols-2">
            <div><Label htmlFor="phone">Mobilnummer</Label><Input id="phone" name="phone" type="tel" autoComplete="tel" defaultValue={contact.phone} maxLength={40} /></div>
          </div>
          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-medium">Anhörig vid olycka <span className="font-normal text-ink-muted">(syns bara för Admin)</span></legend>
            <div><Label htmlFor="emergencyContactName">Namn</Label><Input id="emergencyContactName" name="emergencyContactName" defaultValue={contact.emergencyContactName} maxLength={100} /></div>
            <div><Label htmlFor="emergencyContactPhone">Telefon</Label><Input id="emergencyContactPhone" name="emergencyContactPhone" type="tel" defaultValue={contact.emergencyContactPhone} maxLength={40} /></div>
          </fieldset>
          <div><SubmitButton pendingText="Sparar…">Spara kontaktuppgifter</SubmitButton></div>
        </form>
      ) : null}
    </div>
  );
}
