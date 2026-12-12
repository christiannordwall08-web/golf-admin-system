"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { pillClass } from "@/components/ui/pill";
import type { NavItem } from "./nav-config";

const matches = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/**
 * Flikar överst på sidor som hör till en menypost med `tabs` (till exempel Rangen och Ekonomi för Admin).
 * Visas bara när sidan ligger under någon av flikarna; den mest specifika fliken markeras.
 */
export function NavTabs({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const group = items.find((i) => i.tabs?.some((t) => matches(pathname, t.href)));
  if (!group?.tabs) return null;
  const hits = group.tabs.filter((t) => matches(pathname, t.href));
  const activeHref = hits.sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return (
    <nav aria-label={group.label} className="mb-5 flex flex-wrap gap-2 print:hidden">
      {group.tabs.map((t) => {
        const on = t.href === activeHref;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? "page" : undefined}
            className={pillClass(on)}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
