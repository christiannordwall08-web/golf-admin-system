"use client";

import Link from "next/link";
import { useEffect } from "react";
import { Button, buttonVariants } from "@/components/ui/button";

/**
 * Fel- och "finns inte"-sidor inuti en panel (Admin, Golfshop, Bollplockare). De visas inuti panelens layout,
 * så menyn finns kvar, och har alltid en väg tillbaka till panelens startsida.
 */
export function PortalError({ error, reset, homeHref, homeLabel }: { error: Error & { digest?: string }; reset: () => void; homeHref: string; homeLabel: string }) {
  useEffect(() => {
    // Detaljer loggas på servern; här visas aldrig tekniska felmeddelanden för användaren.
    console.error(error.digest ?? "client error");
  }, [error]);
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center" role="alert">
      <h1 className="text-2xl font-semibold tracking-tight">Något gick fel</h1>
      <p className="max-w-sm text-sm text-ink-muted">Vi kunde inte slutföra det du försökte göra. Försök igen. Om felet kvarstår, kontakta administratören.</p>
      {error.digest ? <p className="text-xs text-ink-muted">Felreferens: {error.digest}</p> : null}
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <Button onClick={reset}>Försök igen</Button>
        <Link href={homeHref} className={buttonVariants({ variant: "secondary" })}>{homeLabel}</Link>
      </div>
    </div>
  );
}

export function PortalNotFound({ homeHref, homeLabel }: { homeHref: string; homeLabel: string }) {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <p className="text-sm font-medium text-brand-700">404</p>
      <h1 className="text-2xl font-semibold tracking-tight">Sidan finns inte</h1>
      <p className="max-w-sm text-sm text-ink-muted">Länken kan vara felaktig eller så har sidan flyttats. Använd menyn eller gå tillbaka till början.</p>
      <Link href={homeHref} className={buttonVariants({ className: "mt-2" })}>{homeLabel}</Link>
    </div>
  );
}
