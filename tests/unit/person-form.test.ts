import { describe, expect, it } from "vitest";
import { parsePersonForm } from "@/app/admin/personal/person-form";

function form(entries: [string, string][]): FormData {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
}

describe("parsePersonForm", () => {
  it("läser ett vanligt formulär med timlön", () => {
    const r = parsePersonForm(form([["firstName", "Lena"], ["lastName", "Berg"], ["email", "l@example.test"], ["workplace", "GOLFSHOP"], ["pay", "HOURLY"], ["hourlyRateKr", "150"]]));
    expect(r).toEqual({ ok: true, values: { firstName: "Lena", lastName: "Berg", email: "l@example.test", workplaces: ["GOLFSHOP"], pay: "HOURLY", hourlyRateKr: "150", isAdmin: false, receivesDailyClosings: false } });
  });

  it("startlönefältet är avstängt (saknas helt) för administratör utan timlön, och det är inget fel", () => {
    // Regression: ett avstängt fält skickas inte med i FormData. Det fick tidigare hela formuläret att avvisas.
    const r = parsePersonForm(form([["firstName", "Adam"], ["lastName", "Admin"], ["email", "a@example.test"], ["workplace", "GOLFSHOP"], ["pay", "NONE"], ["isAdmin", "on"], ["receivesDailyClosings", "on"]]));
    expect(r).toMatchObject({ ok: true, values: { pay: "NONE", hourlyRateKr: "", isAdmin: true, receivesDailyClosings: true, workplaces: ["GOLFSHOP"] } });
  });

  it("båda arbetsplatserna, och okända arbetsplatsvärden slängs", () => {
    const r = parsePersonForm(form([["firstName", "A"], ["lastName", "B"], ["email", "a@b.test"], ["pay", "HOURLY"], ["workplace", "BOLLPLOCKARE"], ["workplace", "GOLFSHOP"], ["workplace", "ADMIN"]]));
    expect(r.ok && r.values.workplaces).toEqual(["BOLLPLOCKARE", "GOLFSHOP"]);
  });

  it("saknas lönesättet avvisas formuläret, men det som valts behålls så att formuläret inte töms", () => {
    const r = parsePersonForm(form([["firstName", "A"], ["lastName", "B"], ["email", "a@b.test"], ["workplace", "GOLFSHOP"], ["isAdmin", "on"]]));
    expect(r).toEqual({ ok: false, values: { workplaces: ["GOLFSHOP"], isAdmin: true, receivesDailyClosings: false } });
  });

  it("ogiltigt lönesätt avvisas", () => {
    expect(parsePersonForm(form([["firstName", "A"], ["lastName", "B"], ["email", "a@b.test"], ["pay", "GRATIS"]])).ok).toBe(false);
  });
});
