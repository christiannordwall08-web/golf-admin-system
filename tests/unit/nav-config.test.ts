import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NAV_BY_ROLE } from "@/components/layout/nav-config";

const pageExists = (href: string) => existsSync(join(process.cwd(), "src/app", href, "page.tsx"));

describe("menyn", () => {
  it("Admin har högst 11 poster och inga döda länkar", () => {
    expect(NAV_BY_ROLE.ADMIN.length).toBeLessThanOrEqual(11);
    for (const item of NAV_BY_ROLE.ADMIN) expect(pageExists(item.href), item.href).toBe(true);
  });

  it("Rangen och Ekonomi samlar sina undersidor som flikar, och varje flik är en riktig sida", () => {
    const admin = NAV_BY_ROLE.ADMIN;
    const rangen = admin.find((i) => i.href === "/admin/bollplockare");
    const ekonomi = admin.find((i) => i.href === "/admin/ekonomi");
    expect(rangen?.tabs?.map((t) => t.href)).toEqual(expect.arrayContaining(["/admin/bollplockare", "/admin/bollplockare/installningar", "/admin/bollplockare/skylt", "/admin/bollplockare/planering"]));
    expect(ekonomi?.tabs?.map((t) => t.href)).toEqual(expect.arrayContaining(["/admin/ekonomi", "/admin/statistik"]));
    for (const t of [...(rangen?.tabs ?? []), ...(ekonomi?.tabs ?? [])]) expect(pageExists(t.href), t.href).toBe(true);
  });

  it("ingen funktion har försvunnit ur Admins meny: alla gamla sidor nås via menyn eller en flik", () => {
    const reachable = new Set(NAV_BY_ROLE.ADMIN.flatMap((i) => [i.href, ...(i.also ?? []), ...(i.tabs?.map((t) => t.href) ?? [])]));
    for (const href of ["/admin", "/admin/personal", "/admin/schema", "/admin/chatt", "/admin/passbyten", "/admin/bollplockare", "/admin/bollplockare/installningar", "/admin/rapporter", "/admin/dagsavslut", "/admin/statistik", "/admin/ekonomi", "/admin/logg", "/admin/konto"]) {
      expect(reachable.has(href), href).toBe(true);
    }
  });

  it("samma sak heter samma i alla menyer", () => {
    for (const role of ["GOLFSHOP", "BOLLPLOCKARE"] as const) {
      expect(NAV_BY_ROLE[role].find((i) => i.href.endsWith("/byten"))?.label).toBe("Passbyten");
      expect(NAV_BY_ROLE[role].find((i) => i.href.endsWith("/ledighet"))?.label).toBe("Önskemål och ledighet");
    }
  });
});
