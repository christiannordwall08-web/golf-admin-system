import { describe, expect, it } from "vitest";
import { NAV_BY_ROLE, NAV_COMBINED, activeNavHref } from "@/components/layout/nav-config";

describe("activeNavHref", () => {
  it("markerar startsidan bara på exakt sökväg", () => {
    expect(activeNavHref(NAV_BY_ROLE.GOLFSHOP, "/golfshop")).toBe("/golfshop");
    expect(activeNavHref(NAV_BY_ROLE.GOLFSHOP, "/golfshop/okand")).toBeUndefined();
  });

  it("markerar menyvalet på flikar via also (även i den nedre menyn)", () => {
    expect(activeNavHref(NAV_BY_ROLE.GOLFSHOP, "/golfshop/lag")).toBe("/golfshop/schema");
    expect(activeNavHref(NAV_BY_ROLE.GOLFSHOP, "/golfshop/lediga-pass")).toBe("/golfshop/byten");
    expect(activeNavHref(NAV_BY_ROLE.BOLLPLOCKARE, "/bollplockare/lediga-pass")).toBe("/bollplockare/byten");
    expect(activeNavHref(NAV_BY_ROLE.BOLLPLOCKARE, "/bollplockare/byten/abc")).toBe("/bollplockare/byten");
  });

  it("väljer den mest specifika posten", () => {
    expect(activeNavHref(NAV_BY_ROLE.ADMIN, "/admin/bollplockare/installningar")).toBe("/admin/bollplockare/installningar");
    expect(activeNavHref(NAV_BY_ROLE.ADMIN, "/admin/bollplockare/skylt")).toBe("/admin/bollplockare/installningar");
    expect(activeNavHref(NAV_BY_ROLE.ADMIN, "/admin/bollplockare")).toBe("/admin/bollplockare");
    expect(activeNavHref(NAV_BY_ROLE.ADMIN, "/admin/ledighet")).toBe("/admin/passbyten");
  });
});

describe("menyerna", () => {
  it("har samma namn på samma funktion i båda personalpanelerna", () => {
    const label = (items: typeof NAV_COMBINED, suffix: string) => items.find((i) => i.href.endsWith(suffix))?.label;
    expect(label(NAV_BY_ROLE.GOLFSHOP, "/byten")).toBe(label(NAV_BY_ROLE.BOLLPLOCKARE, "/byten"));
    expect(label(NAV_BY_ROLE.GOLFSHOP, "/ledighet")).toBe(label(NAV_BY_ROLE.BOLLPLOCKARE, "/ledighet"));
  });

  it("skriver ut 'och' i stället för '&'", () => {
    const all = [...NAV_COMBINED, ...Object.values(NAV_BY_ROLE).flat()];
    expect(all.filter((i) => i.label.includes("&") || i.short?.includes("&"))).toEqual([]);
  });

  it("den samlade vyn har en väg till Mitt konto", () => {
    expect(NAV_COMBINED.some((i) => i.href === "/anstalld/konto")).toBe(true);
  });
});
