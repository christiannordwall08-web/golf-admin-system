"use client";

import { Camera } from "lucide-react";
import { useActionState, useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { SubmitButton } from "@/components/ui/submit-button";
import { isBlurry, laplacianVariance, rgbaToGray, sampleSize } from "@/domain/image-sharpness";
import { type ClosingFormState, submitClosingAction } from "./actions";

/** Mäter skärpan i webbläsaren (ingen bild skickas någonstans för detta). Null om webbläsaren inte klarar det. */
async function measureSharpness(file: File): Promise<number | null> {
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

export function ClosingForm({ dates }: { dates: { value: string; label: string }[] }) {
  const [state, formAction] = useActionState<ClosingFormState, FormData>(submitClosingAction, {});
  // Förhandsvisningen hör till den inskickning den valdes före: efter ett fel tömmer webbläsaren filfältet, och då ska bilden inte se vald ut.
  const [picked, setPicked] = useState<{ url: string; forState: ClosingFormState } | null>(null);
  const [sharp, setSharp] = useState<{ value: number | null; forState: ClosingFormState } | null>(null);
  const preview = picked && picked.forState === state ? picked.url : null;
  const sharpness = sharp && sharp.forState === state ? sharp.value : null;
  const messageRef = useRef<HTMLDivElement>(null);

  // Svaret visas vid knappen, så flytta vyn dit när det kommer.
  useEffect(() => {
    if (state.ok || state.error) messageRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [state]);

  return (
    // key: formuläret nollställs (inklusive vald bild) först efter en lyckad inskickning.
    <form key={state.nonce ?? "form"} action={formAction} className="flex flex-col gap-4">
      <div>
        <Label htmlFor="photo">Bild på dagsavslutet</Label>
        {/* capture öppnar kameran direkt på mobilen; på dator väljs en fil. Typen kontrolleras ändå på servern. */}
        <label
          htmlFor="photo"
          className="mt-1 flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed border-line bg-white p-4 text-center text-sm text-ink-muted hover:border-brand-400 hover:bg-brand-50/40"
        >
          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element -- lokal förhandsvisning av vald fil (blob-URL)
            <img src={preview} alt="Förhandsvisning av vald bild" className="max-h-64 rounded-lg object-contain" />
          ) : (
            <>
              <Camera className="size-8 text-brand-700" aria-hidden />
              <span className="font-medium text-ink">Ta en bild eller välj en bild</span>
              <span>JPEG, PNG eller WebP, högst 10 MB</span>
            </>
          )}
        </label>
        <input
          id="photo"
          name="photo"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          required
          className="sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0];
            setPicked((old) => {
              if (old) URL.revokeObjectURL(old.url);
              return file ? { url: URL.createObjectURL(file), forState: state } : null;
            });
            setSharp(null);
            if (file) void measureSharpness(file).then((value) => setSharp({ value, forState: state }));
          }}
        />
        <input type="hidden" name="sharpness" value={sharpness ?? ""} />
        {isBlurry(sharpness) ? (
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
        <Label htmlFor="closing-note">Kommentar (valfritt)</Label>
        <Input id="closing-note" name="note" maxLength={500} defaultValue={state.values?.note} placeholder="t.ex. kassadifferens, regn på eftermiddagen" />
      </div>

      <div ref={messageRef} className="flex flex-col gap-2" aria-live="polite">
        {state.ok ? <Notice tone="success">{state.message}</Notice> : null}
        {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      </div>

      <SubmitButton size="lg" pendingText="Skickar…" className="w-full sm:w-auto">Skicka dagsavslut</SubmitButton>
    </form>
  );
}
