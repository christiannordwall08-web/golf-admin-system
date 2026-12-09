"use client";

import { Menu, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Brand } from "./brand";
import type { NavItem } from "./nav-config";
import { NavLinks } from "./nav-links";

/** Utfällbar meny för mobil/surfplatta (dolds på stora skärmar där sidofältet visas). */
export function MobileNav({ items, extra, hideButton = false }: { items: NavItem[]; extra?: ReactNode; hideButton?: boolean }) {
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Knappen "Mer" i den nedre navigeringen öppnar samma meny.
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("open-mobile-nav", onOpen);
    return () => window.removeEventListener("open-mobile-nav", onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    // Sidan bakom menyn ska inte scrolla medan menyn är öppen (annars rör sig sidan i stället för menyn).
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      root.style.overflow = previousOverflow;
    };
  }, [open]);

  return (
    <div className="lg:hidden">
      {hideButton ? null : (
        <Button variant="ghost" size="sm" aria-label="Öppna meny" aria-expanded={open} onClick={() => setOpen(true)}>
          <Menu className="size-5" aria-hidden />
        </Button>
      )}
      {/* Portal till <body>: ett föräldraelement med backdrop-filter/transform skulle annars
          göra `fixed` relativt sig självt i stället för skärmen. */}
      {open
        ? createPortal(
            <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Meny">
              <button
                type="button"
                aria-label="Stäng meny"
                className="absolute inset-0 bg-brand-950/40"
                onClick={() => setOpen(false)}
              />
              {/* Panelen scrollar själv: adminmenyn är högre än en telefonskärm (Mitt konto och Logga ut längst ned). */}
              <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col gap-6 overflow-y-auto overscroll-contain bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-pop">
                <div className="flex shrink-0 items-center justify-between">
                  <Brand />
                  <Button ref={closeRef} variant="ghost" size="sm" aria-label="Stäng meny" onClick={() => setOpen(false)}>
                    <X className="size-5" aria-hidden />
                  </Button>
                </div>
                <NavLinks items={items} onNavigate={() => setOpen(false)} />
                {extra ? <div className="mt-auto shrink-0 border-t border-line pt-4">{extra}</div> : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
