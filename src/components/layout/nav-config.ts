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
  /** Flikar som visas överst på alla sidor som hör till posten (så att menyn kan vara kort). */
  tabs?: { href: string; label: string }[];
};

/**
 * Navigering per roll. Lägg bara till `soon: false` (utelämna) när sidan faktiskt finns.
 * Golfshop och Admin ägs av samma utvecklare; Bollplockare-menyn ägs av Bollplockare-utvecklaren
 * (sidorna delar tills vidare komponenter med Golfshop, se src/components/employee).
 */
/** Samlad anställdvy för den som jobbar på båda ställena. */
export const NAV_COMBINED: NavItem[] = [
  { href: "/anstalld", label: "Alla mina pass", icon: "dashboard" },
  { href: "/golfshop", label: "Golfshop", icon: "shop" },
  { href: "/bollplockare", label: "Bollplockare", icon: "pin" },
  { href: "/anstalld/chatt", label: "Chatt", icon: "chat" },
];

export const NAV_BY_ROLE: Record<UserRole, NavItem[]> = {
  ADMIN: [
    { href: "/admin", label: "Översikt", icon: "dashboard" },
    { href: "/admin/personal", label: "Personal", icon: "users" },
    { href: "/admin/schema", label: "Schema", icon: "calendar" },
    { href: "/admin/chatt", label: "Chatt", icon: "chat" },
    { href: "/admin/passbyten", label: "Förfrågningar", icon: "swap", also: ["/admin/ledighet", "/admin/lediga-pass"] },
    {
      href: "/admin/bollplockare",
      label: "Rangen",
      icon: "pin",
      tabs: [
        { href: "/admin/bollplockare", label: "Idag" },
        { href: "/admin/bollplockare/planering", label: "Planera dagar" },
        { href: "/admin/bollplockare/skylt", label: "Skylt" },
        { href: "/admin/bollplockare/installningar", label: "Inställningar" },
      ],
    },
    { href: "/admin/rapporter", label: "Godkänn tid och lön", icon: "report", group: "Lön och kontroll" },
    { href: "/admin/dagsavslut", label: "Dagsavslut", icon: "camera" },
    {
      href: "/admin/ekonomi",
      label: "Ekonomi",
      icon: "chart",
      tabs: [
        { href: "/admin/ekonomi", label: "Översikt" },
        { href: "/admin/statistik", label: "Jämför perioder" },
      ],
    },
    { href: "/admin/logg", label: "Ändringslogg", icon: "report" },
    { href: "/admin/konto", label: "Mitt konto", icon: "user" },
  ],
  GOLFSHOP: [
    { href: "/golfshop", label: "Start", icon: "dashboard" },
    { href: "/golfshop/schema", label: "Schema", icon: "calendar", also: ["/golfshop/lag"] },
    { href: "/golfshop/byten", label: "Passbyten", icon: "swap", also: ["/golfshop/lediga-pass"] },
    { href: "/golfshop/ledighet", label: "Önskemål och ledighet", icon: "calendar" },
    { href: "/golfshop/timmar", label: "Mina timmar", icon: "clock" },
    { href: "/golfshop/dagsavslut", label: "Dagsavslut", icon: "camera" },
    { href: "/golfshop/chatt", label: "Chatt", icon: "chat" },
    { href: "/golfshop/konto", label: "Mitt konto", icon: "user" },
  ],
  BOLLPLOCKARE: [
    { href: "/bollplockare", label: "Start", icon: "dashboard" },
    { href: "/bollplockare/schema", label: "Schema", icon: "calendar", also: ["/bollplockare/lag"] },
    { href: "/bollplockare/byten", label: "Passbyten", icon: "swap" },
    { href: "/bollplockare/ledighet", label: "Önskemål och ledighet", icon: "calendar" },
    { href: "/bollplockare/timmar", label: "Mina timmar", icon: "clock" },
    { href: "/bollplockare/chatt", label: "Chatt", icon: "chat" },
    { href: "/bollplockare/profil", label: "Min profil", icon: "user" },
  ],
};
