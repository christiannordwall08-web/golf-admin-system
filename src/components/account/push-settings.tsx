"use client";

import { useEffect, useState, useTransition } from "react";
import { subscribePushAction, unsubscribePushAction } from "@/app/push-actions";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";

type Status = "loading" | "unsupported" | "ios-install" | "denied" | "off" | "on";

function base64UrlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = (s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * Pushnotiser på den här enheten. På iPhone fungerar push bara när appen lagts till på hemskärmen (iOS 16.4+).
 * `publicKey` är null när push inte är påslaget på servern.
 */
export function PushSettings({ publicKey }: { publicKey: string | null }) {
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    void (async () => {
      const ios = /iPhone|iPad/.test(navigator.userAgent);
      const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !window.isSecureContext) return setStatus(ios && !standalone ? "ios-install" : "unsupported");
      if (Notification.permission === "denied") return setStatus("denied");
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        // Håller servern i synk: prenumerationen hör till inloggningen, så efter en ny inloggning kopplas enheten in igen här.
        const r = await subscribePushAction(sub.toJSON());
        if (!r.ok) {
          setError(r.error ?? "Det gick inte att slå på notiser.");
          return setStatus("off");
        }
        return setStatus("on");
      }
      setStatus("off");
    })().catch(() => setStatus("unsupported"));
  }, []);

  if (!publicKey) return <p className="text-sm text-ink-muted">Pushnotiser är inte påslagna för systemet än. Du ser alla notiser under Notiser.</p>;

  const enable = () =>
    start(async () => {
      setError(null);
      try {
        if ((await Notification.requestPermission()) !== "granted") return setStatus("denied");
        const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) });
        const r = await subscribePushAction(sub.toJSON());
        if (!r.ok) {
          await sub.unsubscribe();
          return setError(r.error ?? "Det gick inte att slå på notiser.");
        }
        setStatus("on");
      } catch {
        setError("Det gick inte att slå på notiser i den här webbläsaren.");
      }
    });

  const disable = () =>
    start(async () => {
      setError(null);
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await unsubscribePushAction(sub.endpoint);
        await sub.unsubscribe();
      }
      setStatus("off");
    });

  return (
    <div className="flex flex-col gap-3">
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {status === "loading" ? <p className="text-sm text-ink-muted">Kontrollerar…</p> : null}
      {status === "unsupported" ? <p className="text-sm text-ink-muted">Den här webbläsaren kan inte ta emot pushnotiser. Du ser alla notiser under Notiser.</p> : null}
      {status === "ios-install" ? (
        <Notice tone="info" title="Lägg till appen på hemskärmen först">På iPhone: tryck på Dela-knappen i Safari, välj Lägg till på hemskärmen och öppna appen därifrån. Sedan kan du slå på notiser här.</Notice>
      ) : null}
      {status === "denied" ? <Notice tone="warning">Notiser är blockerade för appen i telefonens eller webbläsarens inställningar. Tillåt dem där och ladda om sidan.</Notice> : null}
      {status === "off" ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={enable} disabled={pending}>{pending ? "Slår på…" : "Slå på notiser på den här enheten"}</Button>
          <span className="text-xs text-ink-muted">Till exempel nya lediga pass, bytesförfrågningar och svar på ledighet.</span>
        </div>
      ) : null}
      {status === "on" ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium text-emerald-700">Notiser är på för den här enheten.</span>
          <Button variant="secondary" size="sm" onClick={disable} disabled={pending}>Stäng av</Button>
        </div>
      ) : null}
    </div>
  );
}
