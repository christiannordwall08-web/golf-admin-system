"use client";

import { Camera } from "lucide-react";
import { useActionState, useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { SubmitButton } from "@/components/ui/submit-button";
import { HEIC_MESSAGE, MAX_CLOSING_IMAGE_BYTES } from "@/domain/daily-closing";
import { isBlurry, laplacianVariance, rgbaToGray, sampleSize } from "@/domain/image-sharpness";
import { isHeicLike, resizeImageToJpeg } from "@/lib/image-resize";
import { type ClosingFormState, submitClosingAction } from "./actions";

/** Mäter skärpan i webbläsaren (ingen bild skickas någonstans för detta). Null om webbläsaren inte klarar det. */
async function measureSharpness(file: Blob): Promise<number | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = sampleSize(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    return laplacianVariance(rgbaToGray(ctx.getImageData(0, 0, width, height).data, width, height), width, height);
  } catch {
    return null;
  }
}

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

type Photo = { file: File; preview: string; sharpness: number | null };

/**
 * Gör den valda bilden klar att skicka: skalas ned och kodas om till JPEG här i webbläsaren (liten fil, ingen
 * metadata, rättvänd). Går det inte används originalet om det är en tillåten typ och inte för stort.
 */
async function preparePhoto(original: File): Promise<{ ok: true; file: File } | { ok: false; message: string }> {
  const resized = await resizeImageToJpeg(original);
  if (resized.ok) {
    if (resized.file.size > MAX_CLOSING_IMAGE_BYTES) return { ok: false, message: "Bilden är för stor (högst 10 MB). Ta en ny bild." };
    return { ok: true, file: resized.file };
  }
  if (isHeicLike(original)) return { ok: false, message: HEIC_MESSAGE };
  if (!ALLOWED_TYPES.has(original.type)) return { ok: false, message: "Bilden kunde inte läsas. Ta en ny bild med kameran, eller välj en JPEG-, PNG- eller WebP-bild." };
  if (original.size > MAX_CLOSING_IMAGE_BYTES) return { ok: false, message: "Bilden är för stor (högst 10 MB) och kunde inte göras mindre här. Ta en ny bild med kameran." };
  return { ok: true, file: original };
}

export function ClosingForm({ dates }: { dates: { value: string; label: string }[] }) {
  const [state, formAction] = useActionState<ClosingFormState, FormData>(submitClosingAction, {});
  // key: formuläret (inklusive vald bild) nollställs först efter en lyckad inskickning. Vid fel står bilden kvar.
  return <ClosingFields key={state.nonce ?? "form"} state={state} formAction={formAction} dates={dates} />;
}

function ClosingFields({
  state,
  formAction,
  dates,
}: {
  state: ClosingFormState;
  formAction: (fd: FormData) => void;
  dates: { value: string; label: string }[];
}) {
  // Bilden hålls här (inte i filfältet): React tömmer formulärets fält efter varje inskickning, även när servern svarar
  // med fel. Då finns bilden ändå kvar och förhandsvisningen stämmer med det som skickas.
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);

  useEffect(() => () => {
    if (photo) URL.revokeObjectURL(photo.preview);
  }, [photo]);

  async function choose(original: File | undefined) {
    if (!original) return;
    setPhotoError(null);
    setProcessing(true);
    const prepared = await preparePhoto(original);
    setProcessing(false);
    if (!prepared.ok) {
      setPhoto(null);
      setPhotoError(prepared.message);
      return;
    }
    const sharpness = await measureSharpness(prepared.file);
    setPhoto({ file: prepared.file, preview: URL.createObjectURL(prepared.file), sharpness });
  }

  return (
    <form
      action={(fd: FormData) => {
        if (photo) fd.set("photo", photo.file, photo.file.name);
        formAction(fd);
      }}
      onSubmit={(e) => {
        // Utan bild skickas inget (och det som skrivits in står kvar). Webbläsarens egen bubbla syns inte på ett dolt fält.
        if (processing) {
          e.preventDefault();
          setPhotoError("Vänta, bilden förbereds.");
        } else if (!photo) {
          e.preventDefault();
          setPhotoError("Ta en bild på dagsavslutet, eller välj en bild.");
        }
      }}
      className="flex flex-col gap-4"
    >
      {state.ok ? <Notice tone="success">{state.message}</Notice> : null}
      {state.error ? <Notice tone="danger">{state.error}{photo ? " Bilden är kvar, du behöver inte välja den igen." : ""}</Notice> : null}

      <div>
        <Label htmlFor="photo">Bild på dagsavslutet</Label>
        {/* capture öppnar kameran direkt på mobilen; på dator väljs en fil. Typen kontrolleras ändå på servern. */}
        <label
          htmlFor="photo"
          className="mt-1 flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed border-line bg-white p-4 text-center text-sm text-ink-muted hover:border-brand-400 hover:bg-brand-50/40 has-[:focus-visible]:border-brand-500 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-300"
        >
          {processing ? (
            <span className="font-medium text-ink">Förbereder bilden…</span>
          ) : photo ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- lokal förhandsvisning av vald fil (blob-URL) */}
              <img src={photo.preview} alt="Förhandsvisning av vald bild" className="max-h-64 rounded-lg object-contain" />
              <span className="text-xs">Tryck för att byta bild</span>
            </>
          ) : (
            <>
              <Camera className="size-8 text-brand-700" aria-hidden />
              <span className="font-medium text-ink">Ta en bild eller välj en bild</span>
              <span>JPEG, PNG eller WebP. Stora bilder görs mindre automatiskt.</span>
            </>
          )}
          {/* Inget name: bilden skickas från state (nedskalad), aldrig originalet från fältet. */}
          <input
            id="photo"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            className="sr-only"
            aria-describedby={photoError ? "photo-error" : undefined}
            onChange={(e) => {
              void choose(e.target.files?.[0]);
              e.target.value = ""; // samma fil kan väljas igen
            }}
          />
        </label>
        <input type="hidden" name="sharpness" value={photo?.sharpness ?? ""} />
        {photoError ? (
          <div className="mt-2" id="photo-error">
            <Notice tone="danger">{photoError}</Notice>
          </div>
        ) : null}
        {isBlurry(photo?.sharpness ?? null) ? (
          <div className="mt-2">
            <Notice tone="warning">Bilden ser suddig ut. Ta gärna en ny bild där alla siffror syns skarpt. Du kan ändå skicka den, men då märks den för kontroll.</Notice>
          </div>
        ) : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="workDate">Dagen avslutet gäller</Label>
          <Select id="workDate" name="workDate" defaultValue={state.values?.workDate ?? dates[0]?.value}>
            {dates.map((d) => (
              <option key={d.value} value={d.value}>{d.label}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="total">Dagens summa (kr)</Label>
          <Input id="total" name="total" inputMode="decimal" autoComplete="off" placeholder="t.ex. 12 345,50" defaultValue={state.values?.total} required />
        </div>
      </div>

      <fieldset className="rounded-2xl border border-line bg-white p-4">
        <legend className="px-1 text-sm font-semibold text-ink">Från kvittot (för statistiken)</legend>
        <p className="mb-3 text-sm text-ink-muted">Skriv av raderna på kvittot. Golfshopen och rangen ska tillsammans bli dagens summa. Du kan lämna det tomt, men då syns inte dagen i statistiken per verksamhet.</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <Label htmlFor="shop">Golfshopen (kr)</Label>
            <Input id="shop" name="shop" inputMode="decimal" autoComplete="off" placeholder="t.ex. 9 000" defaultValue={state.values?.shop} />
          </div>
          <div>
            <Label htmlFor="range">Rangen (kr)</Label>
            <Input id="range" name="range" inputMode="decimal" autoComplete="off" placeholder="t.ex. 3 345,50" defaultValue={state.values?.range} />
          </div>
          <div>
            <Label htmlFor="vat">Varav moms (kr)</Label>
            <Input id="vat" name="vat" inputMode="decimal" autoComplete="off" placeholder="t.ex. 2 469" defaultValue={state.values?.vat} />
          </div>
        </div>
      </fieldset>

      <div>
        <Label htmlFor="note">Kommentar (valfritt)</Label>
        <Input id="note" name="note" maxLength={500} defaultValue={state.values?.note} placeholder="t.ex. kassadifferens, regn på eftermiddagen" />
      </div>

      <SubmitButton size="lg" pendingText="Skickar…" className="w-full sm:w-auto">Skicka dagsavslut</SubmitButton>
    </form>
  );
}
