import { describe, expect, it } from "vitest";
import { type SuggestDay, type SuggestPerson, buildSuggestion, slotMinutes } from "@/domain/schedule-suggest";

const set = (...d: string[]) => new Set(d);
const person = (id: string, over: Partial<SuggestPerson> = {}): SuggestPerson => ({
  id,
  name: id,
  wantedShifts: null,
  cannot: set(),
  prefer: set(),
  blocked: set(),
  existing: { shifts: 0, weekendShifts: 0, dates: set() },
  history: { minutes: 0, weekendShifts: 0, swapsAway: 0 },
  ...over,
});
// december 2026: lördagar 5, 12, 19, 26 och söndagar 6, 13, 20, 27
const WEEKENDS = ["2026-12-05", "2026-12-06", "2026-12-12", "2026-12-13", "2026-12-19", "2026-12-20", "2026-12-26", "2026-12-27"];
const days = (need = 2, dates: string[] = WEEKENDS): SuggestDay[] => dates.map((date) => ({ date, weekend: true, need }));
const run = (people: SuggestPerson[], d: SuggestDay[] = days()) => buildSuggestion({ people, days: d, from: "11:00", to: "15:00" });
const countOf = (s: ReturnType<typeof run>, id: string) => s.assignments.filter((a) => a.personId === id).length;

describe("schemaförslag: rättvisa", () => {
  it("fyra personer delar 16 helgpass lika, och ingen får två pass samma dag", () => {
    const s = run([person("Cecilia"), person("Hanna"), person("Tora"), person("Mia")]);
    expect(s.unfilled).toEqual([]);
    expect(s.assignments).toHaveLength(16);
    for (const id of ["Cecilia", "Hanna", "Tora", "Mia"]) expect(countOf(s, id)).toBe(4);
    const perDay = new Map<string, string[]>();
    for (const a of s.assignments) perDay.set(a.date, [...(perDay.get(a.date) ?? []), a.personId]);
    for (const list of perDay.values()) expect(new Set(list).size).toBe(list.length);
  });

  it("den som jobbat fler helger tidigare får färre nu", () => {
    const s = run([person("A", { history: { minutes: 3000, weekendShifts: 8, swapsAway: 0 } }), person("B"), person("C")], days(1));
    expect(countOf(s, "A")).toBeLessThan(countOf(s, "B"));
    expect(countOf(s, "A")).toBeLessThanOrEqual(2);
  });

  it("pass som redan ligger inne räknas med", () => {
    const s = run([person("A", { existing: { shifts: 3, weekendShifts: 3, dates: set("2026-12-27") } }), person("B"), person("C")], days(1, WEEKENDS.slice(0, 7)));
    expect(countOf(s, "A")).toBeLessThan(countOf(s, "B"));
    expect(s.people.find((p) => p.personId === "A")?.total).toBe(3 + countOf(s, "A"));
  });

  it("den som ofta bytt bort pass nyligen får lite färre, allt annat lika", () => {
    const s = run([person("A", { history: { minutes: 0, weekendShifts: 0, swapsAway: 6 } }), person("B")], days(1, WEEKENDS.slice(0, 5)));
    expect(countOf(s, "A")).toBeLessThan(countOf(s, "B"));
  });
});

describe("schemaförslag: önskemål och hårda regler", () => {
  it("föreslår aldrig en dag man inte kan, har ledigt eller redan har ett krockande pass", () => {
    const s = run([person("A", { cannot: set(...WEEKENDS.slice(0, 4)), blocked: set("2026-12-19") }), person("B"), person("C")], days(2));
    for (const a of s.assignments.filter((x) => x.personId === "A")) {
      expect([...WEEKENDS.slice(0, 4), "2026-12-19"]).not.toContain(a.date);
    }
  });

  it("önskade dagar går före när det inte krockar med rättvisan", () => {
    const s = run([person("A", { prefer: set("2026-12-05", "2026-12-12") }), person("B"), person("C")], days(1, ["2026-12-05", "2026-12-06", "2026-12-12", "2026-12-13"]));
    expect(s.assignments.find((a) => a.date === "2026-12-05")?.personId).toBe("A");
    expect(s.assignments.find((a) => a.date === "2026-12-05")?.reasons).toContain("Önskade den här dagen");
    expect(s.people.find((p) => p.personId === "A")?.preferGranted).toBe(2);
  });

  it("önskat antal pass överskrids inte om andra kan ta dem", () => {
    const s = run([person("A", { wantedShifts: 2 }), person("B"), person("C"), person("D")], days(1));
    expect(countOf(s, "A")).toBeLessThanOrEqual(2);
  });

  it("den som vill ha många pass får fler", () => {
    const s = run([person("A", { wantedShifts: 6 }), person("B", { wantedShifts: 1 }), person("C", { wantedShifts: 1 })], days(1));
    expect(countOf(s, "A")).toBeGreaterThan(countOf(s, "B"));
  });

  it("helst inte två dagar i rad", () => {
    const s = run([person("A"), person("B")], days(1, ["2026-12-05", "2026-12-06", "2026-12-12", "2026-12-13"]));
    // lördag och söndag samma helg: varsin person
    expect(s.assignments.find((a) => a.date === "2026-12-05")?.personId).not.toBe(s.assignments.find((a) => a.date === "2026-12-06")?.personId);
  });
});

describe("schemaförslag: det som inte går", () => {
  it("en dag ingen kan blir 'saknas' med en förklaring, och resten fylls", () => {
    const s = run([person("A", { cannot: set("2026-12-05") }), person("B", { blocked: set("2026-12-05") })], days(1, ["2026-12-05", "2026-12-06"]));
    expect(s.unfilled).toHaveLength(1);
    expect(s.unfilled[0]).toMatchObject({ date: "2026-12-05", missing: 1 });
    expect(s.unfilled[0].why).toContain("A (kan inte)");
    expect(s.unfilled[0].why).toContain("B (har ett pass som krockar)");
    expect(s.assignments.map((a) => a.date)).toEqual(["2026-12-06"]);
  });

  it("behovet större än antalet personer fyller så många det går", () => {
    const s = run([person("A"), person("B")], days(3, ["2026-12-05"]));
    expect(s.assignments).toHaveLength(2);
    expect(s.unfilled).toEqual([{ date: "2026-12-05", missing: 1, why: expect.stringContaining("har redan pass") }]);
  });

  it("ingen person alls, eller inget behov, ger ett tomt men giltigt resultat", () => {
    expect(run([], days(1, ["2026-12-05"])).unfilled[0].why).toContain("Ingen person ingår");
    expect(run([person("A")], days(0)).assignments).toEqual([]);
  });
});

describe("schemaförslag: förutsägbarhet", () => {
  it("samma indata ger exakt samma förslag varje gång", () => {
    const people = () => [person("Hanna", { prefer: set("2026-12-12") }), person("Tora"), person("Mia", { cannot: set("2026-12-05") }), person("Cecilia")];
    expect(run(people())).toEqual(run(people()));
    expect(run(people().reverse())).toEqual(run(people())); // ordningen på personerna spelar ingen roll
  });
  it("passtiden räknas i minuter", () => {
    expect(slotMinutes("11:00", "15:00")).toBe(240);
    expect(run([person("A")], days(1, ["2026-12-05"])).people[0].addedMinutes).toBe(240);
  });
});
