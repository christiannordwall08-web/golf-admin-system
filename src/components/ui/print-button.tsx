"use client";

import { Printer } from "lucide-react";
import { Button } from "./button";

/** Öppnar webbläsarens utskrift (där man även kan välja "Spara som PDF"). Menyer och knappar döljs vid utskrift. */
export function PrintButton({ children = "Skriv ut / PDF" }: { children?: React.ReactNode }) {
  return (
    <Button type="button" variant="secondary" onClick={() => window.print()} className="print:hidden">
      <Printer className="size-4" aria-hidden /> {children}
    </Button>
  );
}
