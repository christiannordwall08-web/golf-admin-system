import Link from "next/link";
import { cn } from "@/lib/utils";

export type SectionTab = { href: string; label: string; /** Visas efter namnet, till exempel antal som väntar. */ badge?: number };

/**
 * Flikar som binder ihop sidor som hör ihop (till exempel "Mitt schema" och "Alla som jobbar"), så att menyn kan vara kort.
 * Den aktiva fliken anges av sidan själv, utan beräkningar i webbläsaren.
 */
export function SectionTabs({ tabs, active, className }: { tabs: SectionTab[]; active: string; className?: string }) {
  return (
    <nav aria-label="Avdelningar" className={cn("mb-5 flex flex-wrap gap-2 print:hidden", className)}>
      {tabs.map((t) => {
        const on = t.href === active;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? "page" : undefined}
            className={cn(
              "inline-flex min-h-10 items-center gap-2 rounded-full border px-4 text-sm font-medium",
              on ? "border-brand-700 bg-brand-700 text-white" : "border-line bg-white text-ink-muted hover:bg-brand-50",
            )}
          >
            {t.label}
            {t.badge ? <span className={cn("rounded-full px-1.5 text-xs", on ? "bg-white/20" : "bg-brand-100 text-brand-800")}>{t.badge}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}

/** Flikarna för personalens schema (golfshop och bollplockare). */
export const scheduleTabs = (area: "golfshop" | "bollplockare"): SectionTab[] => [
  { href: `/${area}/schema`, label: "Mitt schema" },
  { href: `/${area}/lag`, label: "Alla som jobbar" },
];

/** Flikarna för passbyten och lediga pass (lediga pass finns bara i golfshopen). */
export const swapTabs = (area: "golfshop" | "bollplockare"): SectionTab[] =>
  area === "golfshop"
    ? [{ href: "/golfshop/byten", label: "Passbyten" }, { href: "/golfshop/lediga-pass", label: "Lediga pass att ta" }]
    : [{ href: "/bollplockare/byten", label: "Passbyten" }];

/** Flikarna för Admins förfrågningar. */
export const adminRequestTabs = (counts: { swaps?: number; timeOff?: number } = {}): SectionTab[] => [
  { href: "/admin/passbyten", label: "Passbyten", badge: counts.swaps },
  { href: "/admin/ledighet", label: "Ledighet", badge: counts.timeOff },
  { href: "/admin/lediga-pass", label: "Lediga pass" },
];

export const adminRangeTabs: SectionTab[] = [
  { href: "/admin/bollplockare/omrade", label: "Område (karta)" },
  { href: "/admin/bollplockare/installningar", label: "Tider" },
];
