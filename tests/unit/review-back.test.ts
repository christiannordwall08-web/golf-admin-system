import { describe, expect, it } from "vitest";
import { reviewBackLabel, reviewBackPath, reviewHref } from "@/domain/review-back";

describe("tillbaka till listan efter granskning", () => {
  it("godtar bara interna adresser under /admin/", () => {
    expect(reviewBackPath("/admin/rapporter?m=2026-12&status=NEEDS_REVIEW")).toBe("/admin/rapporter?m=2026-12&status=NEEDS_REVIEW");
    expect(reviewBackPath("/admin/bollplockare")).toBe("/admin/bollplockare");
    expect(reviewBackPath("/admin/rapporter/person/abc?m=2026-12")).toBe("/admin/rapporter/person/abc?m=2026-12");
    for (const bad of [undefined, null, "", "https://evil.example/admin/x", "//evil.example", "/\\evil", "/login", "/golfshop/schema", "/admin/../login", "javascript:alert(1)", "/admin\nx"]) {
      expect(reviewBackPath(bad as string | null | undefined)).toBeNull();
    }
  });

  it("länken till passet bär med vägen tillbaka, och texten säger vart man kommer", () => {
    const back = "/admin/rapporter?m=2026-12&status=NEEDS_REVIEW";
    const href = reviewHref("cabc123", back);
    expect(href).toBe(`/admin/bollplockare/pass/cabc123?tillbaka=${encodeURIComponent(back)}`);
    expect(reviewBackPath(decodeURIComponent(href.split("tillbaka=")[1]))).toBe(back);
    expect(reviewBackLabel(back)).toBe("Tillbaka till granskningslistan");
    expect(reviewBackLabel("/admin/rapporter/person/abc?m=2026-12")).toBe("Tillbaka till månadsrapporten");
    expect(reviewBackLabel("/admin/rapporter?m=2026-12")).toBe("Tillbaka till tid och lön");
    expect(reviewBackLabel("/admin/bollplockare")).toBe("Tillbaka");
  });
});
