"use client";

import {
  ArrowLeftRight,
  CalendarDays,
  CalendarPlus,
  Camera,
  ChartColumn,
  Clock,
  FileSpreadsheet,
  LayoutDashboard,
  type LucideIcon,
  Map as MapIcon,
  MapPin,
  MessagesSquare,
  Settings,
  Store,
  User,
  Users,
} from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import type { NavIcon, NavItem } from "./nav-config";

export const NAV_ICONS: Record<NavIcon, LucideIcon> = {
  dashboard: LayoutDashboard,
  users: Users,
  calendar: CalendarDays,
  swap: ArrowLeftRight,
  clock: Clock,
  report: FileSpreadsheet,
  camera: Camera,
  shop: Store,
  pin: MapPin,
  map: MapIcon,
  settings: Settings,
  user: User,
  open: CalendarPlus,
  chart: ChartColumn,
  chat: MessagesSquare,
};

export function NavLinks({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  // Startsidan (första posten) är bara aktiv på exakt sökväg, övriga även för undersidor.
  const rootHref = items[0]?.href;
  const matches = (href: string) => (href === rootHref ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));
  // Bara den mest specifika posten markeras (annars lyser både "Bollplockare" och "Rangens inställningar"). Flikar räknas med via `also`.
  const specificity = (i: NavItem) => Math.max(-1, ...[i.href, ...(i.also ?? []), ...(i.tabs?.map((t) => t.href) ?? [])].filter(matches).map((h) => h.length));
  const activeHref = items.filter((i) => !i.soon && specificity(i) >= 0).sort((a, b) => specificity(b) - specificity(a))[0]?.href;

  return (
    <nav aria-label="Huvudmeny" className="flex flex-col gap-1">
      {items.map((item) => {
        const Icon = NAV_ICONS[item.icon];
        const base = "flex h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium max-lg:h-12";
        const heading = item.group ? (
          <p className="mt-3 mb-1 px-3 text-xs font-semibold tracking-wide text-ink-muted/80 uppercase">{item.group}</p>
        ) : null;

        if (item.soon) {
          return (
            <Fragment key={item.href}>
              {heading}
              <span aria-disabled="true" className={cn(base, "cursor-not-allowed text-ink-muted/60 select-none")}>
                <Icon className="size-[18px]" aria-hidden />
                <span className="flex-1">{item.label}</span>
                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-stone-500 uppercase">
                  Snart
                </span>
              </span>
            </Fragment>
          );
        }

        const active = item.href === activeHref;
        return (
          <Fragment key={item.href}>
            {heading}
            <Link
              href={item.href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                base,
                "transition-colors",
                active ? "bg-brand-50 text-brand-800" : "text-ink-muted hover:bg-brand-50/60 hover:text-ink",
              )}
            >
              <Icon className={cn("size-[18px]", active && "text-brand-700")} aria-hidden />
              {item.label}
            </Link>
          </Fragment>
        );
      })}
    </nav>
  );
}
