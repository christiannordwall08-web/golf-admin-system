"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import type { NavItem } from "./nav-config";
import { NAV_ICONS } from "./nav-links";

const MAX_DIRECT = 4;

/**
 * Nedre navigering på telefon: de viktigaste sidorna en tummeslängd bort.
 * Fler än fem sidor: de fyra första visas och "Meny" öppnar hela menyn.
 */
export function BottomNav({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const live = items.filter((i) => !i.soon);
  const overflow = live.length > MAX_DIRECT + 1;
  const shown = overflow ? live.slice(0, MAX_DIRECT) : live;
  const rootHref = items[0]?.href;

  return (
    <nav aria-label="Snabbmeny" className="fixed inset-x-0 bottom-0 z-30 print:hidden border-t border-line bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
      <ul className="mx-auto flex max-w-xl">
        {shown.map((item) => {
          const Icon = NAV_ICONS[item.icon];
          const active = item.href === rootHref ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href} className="flex-1">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn("flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium", active ? "text-brand-800" : "text-ink-muted")}
              >
                <Icon className={cn("size-5", active && "text-brand-700")} aria-hidden />
                <span className="max-w-full truncate">{item.label}</span>
              </Link>
            </li>
          );
        })}
        {overflow ? (
          <li className="flex-1">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event("open-mobile-nav"))}
              className="flex min-h-14 w-full flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium text-ink-muted"
            >
              <Menu className="size-5" aria-hidden />
              Meny
            </button>
          </li>
        ) : null}
      </ul>
    </nav>
  );
}
