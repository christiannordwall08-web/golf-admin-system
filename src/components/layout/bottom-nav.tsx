"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { activeNavHref, type NavItem } from "./nav-config";
import { NAV_ICONS } from "./nav-links";

const MAX_DIRECT = 4;

/**
 * Nedre navigering på telefon: de viktigaste sidorna en tummeslängd bort.
 * De fyra första sidorna visas och "Meny" öppnar hela menyn. Menyn finns alltid med, eftersom den är
 * enda vägen till resten av sidorna, arbetsplatsväxlaren och Logga ut (sidhuvudet har ingen menyknapp när
 * den nedre menyn används).
 */
export function BottomNav({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const live = items.filter((i) => !i.soon);
  const shown = live.slice(0, MAX_DIRECT);
  // Samma markering som sidomenyn, inklusive flikar (`also`): /golfshop/lag markerar Schema.
  const activeHref = activeNavHref(items, pathname);
  const menuActive = activeHref !== undefined && !shown.some((i) => i.href === activeHref);

  return (
    <nav aria-label="Snabbmeny" className="fixed inset-x-0 bottom-0 z-30 print:hidden border-t border-line bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
      <ul className="mx-auto flex max-w-xl">
        {shown.map((item) => {
          const Icon = NAV_ICONS[item.icon];
          const active = item.href === activeHref;
          return (
            <li key={item.href} className="min-w-0 flex-1">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn("flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium", active ? "text-brand-800" : "text-ink-muted")}
              >
                <Icon className={cn("size-5", active && "text-brand-700")} aria-hidden />
                <span className="max-w-full truncate">{item.short ?? item.label}</span>
              </Link>
            </li>
          );
        })}
        <li className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event("open-mobile-nav"))}
            className={cn("flex min-h-14 w-full flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium", menuActive ? "text-brand-800" : "text-ink-muted")}
          >
            <Menu className={cn("size-5", menuActive && "text-brand-700")} aria-hidden />
            Meny
          </button>
        </li>
      </ul>
    </nav>
  );
}
