import type { UserRole } from "@/domain/roles";

export type NavIcon =
  | "dashboard"
  | "users"
  | "calendar"
  | "swap"
  | "clock"
  | "report"
  | "camera"
  | "shop"
  | "pin"
  | "map"
  | "settings"
  | "user"
  /** Lediga pass. */
  | "open"
  /** Ekonomi (diagram). */
  | "chart"
  /** Chatt. */
  | "chat";

export type NavItem = {
  href: string;
  label: string;
  icon: NavIcon;
  /** true = funktionen finns inte ännu. Visas avstängd med "Snart" – aldrig som en fungerande länk. */
  soon?: boolean;
  /** Rubrik som visas ovanför posten när den börjar en ny grupp i menyn. */
  group?: string;
  /** Andra sökvägar som hör till samma menyval (flikar): menyvalet markeras även där. */
  also?: string[];
  /** Kortare namn i den nedre menyn på telefon, där varje val bara är cirka 75 px brett. */
  short?: string;
};

/**
 * Vilket menyval som ska markeras på `pathname`. Startsidan (första posten) gäller bara på exakt sökväg, övriga även
 * för undersidor och för sökvägarna i `also`. Bara den mest specifika posten markeras (annars lyser både
 * "Bollplockare" och "Rangens inställningar"). Används av både sidomenyn och den nedre menyn.
 */
export function activeNavHref(items: NavItem[], pathname: string): string | undefined {
  const rootHref = items[0]?.href;
  const matches = (href: string) => (href === rootHref ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));
  const specificity = (i: NavItem) => Math.max(-1, ...[i.href, ...(i.also ?? [])].filter(matches).map((h) => h.length));
  return items
    .filter((i) => !i.soon && specificity(i) >= 0)
    .sort((a, b) => specificity(b) - specificity(a))[0]?.href;
}

/**
 * Navigering per roll. Lägg bara till `soon: false` (utelämna) när sidan faktiskt finns.
 * Golfshop och Admin ägs av samma utvecklare; Bollplockare-menyn ägs av Bollplockare-utvecklaren
 * (sidorna delar tills vidare komponenter med Golfshop, se src/components/employee).
 */
/** Samlad anställdvy för den som jobbar på båda ställena. */
export const NAV_COMBINED: NavItem[] = [
  { href: "/anstalld", label: "Alla mina pass", icon: "dashboard", short: "Mina pass" },
  { href: "/golfshop", label: "Golfshop", icon: "shop" },
  { href: "/bollplockare", label: "Bollplockare", icon: "pin" },
  { href: "/anstalld/chatt", label: "Chatt", icon: "chat" },
  { href: "/anstalld/konto", label: "Mitt konto", icon: "user" },
];

export const NAV_BY_ROLE: Record<UserRole, NavItem[]> = {
  ADMIN: [
    { href: "/admin", label: "Översikt", icon: "dashboard" },
    { href: "/admin/personal", label: "Personal", icon: "users" },
    { href: "/admin/schema", label: "Schema", icon: "calendar" },
    { href: "/admin/chatt", label: "Chatt", icon: "chat" },
    { href: "/admin/passbyten", label: "Förfrågningar", icon: "swap", also: ["/admin/ledighet", "/admin/lediga-pass"] },
    { href: "/admin/bollplockare", label: "Bollplockare", icon: "pin", group: "Rangen" },
    { href: "/admin/bollplockare/installningar", label: "Rangens inställningar", icon: "settings", also: ["/admin/bollplockare/skylt"] },
    { href: "/admin/rapporter", label: "Godkänn tid och lön", icon: "report", group: "Lön och kontroll" },
    { href: "/admin/dagsavslut", label: "Dagsavslut", icon: "camera" },
    { href: "/admin/statistik", label: "Statistik", icon: "chart" },
    { href: "/admin/ekonomi", label: "Ekonomi", icon: "chart" },
    { href: "/admin/logg", label: "Ändringslogg", icon: "report" },
    { href: "/admin/konto", label: "Mitt konto", icon: "user", group: "Du" },
  ],
  GOLFSHOP: [
    { href: "/golfshop", label: "Start", icon: "dashboard" },
    { href: "/golfshop/schema", label: "Schema", icon: "calendar", also: ["/golfshop/lag"] },
    { href: "/golfshop/byten", label: "Byta eller ta pass", short: "Byten", icon: "swap", also: ["/golfshop/lediga-pass"] },
    { href: "/golfshop/ledighet", label: "Ledighet och önskemål", short: "Ledighet", icon: "calendar" },
    { href: "/golfshop/timmar", label: "Mina timmar", icon: "clock" },
    { href: "/golfshop/dagsavslut", label: "Dagsavslut", icon: "camera" },
    { href: "/golfshop/chatt", label: "Chatt", icon: "chat" },
    { href: "/golfshop/konto", label: "Mitt konto", icon: "user" },
  ],
  BOLLPLOCKARE: [
    { href: "/bollplockare", label: "Start", icon: "dashboard" },
    { href: "/bollplockare/schema", label: "Schema", icon: "calendar", also: ["/bollplockare/lag"] },
    { href: "/bollplockare/byten", label: "Byta eller ta pass", short: "Byten", icon: "swap", also: ["/bollplockare/lediga-pass"] },
    { href: "/bollplockare/ledighet", label: "Ledighet och önskemål", short: "Ledighet", icon: "calendar" },
    { href: "/bollplockare/timmar", label: "Mina timmar", icon: "clock" },
    { href: "/bollplockare/chatt", label: "Chatt", icon: "chat" },
    { href: "/bollplockare/profil", label: "Min profil", icon: "user" },
  ],
};
