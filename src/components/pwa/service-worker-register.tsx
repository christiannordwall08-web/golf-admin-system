"use client";

import { useEffect } from "react";
import { syncPushAction } from "@/app/push-actions";

/**
 * Registrerar service workern (installerbar app och push). Bara i drift och bara på https.
 * Push är kopplat till sessionen: finns redan tillstånd och en prenumeration på enheten kopplas den till den nuvarande inloggningen
 * vid sidladdning, annars slutar notiserna efter en ny inloggning. Fel ignoreras tyst (push är aldrig nödvändigt för att använda appen).
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator) || !window.isSecureContext) return;
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then(async (registration) => {
        if (!("PushManager" in window) || !("Notification" in window) || Notification.permission !== "granted") return;
        const sub = await registration.pushManager.getSubscription();
        if (sub) await syncPushAction(sub.toJSON());
      })
      .catch(() => undefined);
  }, []);
  return null;
}
