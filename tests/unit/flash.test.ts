import { describe, expect, it } from "vitest";
import { GENERIC_FLASH_ERRORS, flashErrorCode, flashErrorText } from "@/domain/flash";

const KNOWN = {
  "redan-avgjord": "Förfrågan är redan avgjord.",
  krockar: "Personen har ett pass som krockar.",
};

describe("flashErrorCode", () => {
  it("ger tabellens kod när meddelandet finns där", () => {
    expect(flashErrorCode({ code: "CONFLICT", message: "Förfrågan är redan avgjord." }, KNOWN)).toBe("redan-avgjord");
  });

  it("använder ett mönster för meddelanden med namn eller antal", () => {
    expect(flashErrorCode({ code: "VALIDATION", message: "Anna Svensson: Har ett pass som krockar." }, KNOWN, [[/pass som krockar/, "krockar"]])).toBe("krockar");
  });

  it("ignorerar ett mönster vars kod saknas i tabellen", () => {
    expect(flashErrorCode({ code: "VALIDATION", message: "x" }, KNOWN, [[/x/, "finns-inte"]])).toBe("fel");
  });

  it.each([
    ["FORBIDDEN", "behorighet"],
    ["UNAUTHENTICATED", "behorighet"],
    ["NOT_FOUND", "saknas"],
    ["CONFLICT", "krock"],
    ["VALIDATION", "fel"],
    [undefined, "fel"],
  ])("faller tillbaka på feltypen %s → %s", (code, expected) => {
    expect(flashErrorCode({ code, message: "Något helt annat." }, KNOWN)).toBe(expected);
  });
});

describe("flashErrorText", () => {
  it("slår upp sidans egna koder och de generella", () => {
    expect(flashErrorText("redan-avgjord", KNOWN)).toBe("Förfrågan är redan avgjord.");
    expect(flashErrorText("saknas", KNOWN)).toBe(GENERIC_FLASH_ERRORS.saknas);
  });

  it("visar aldrig fritext ur adressen", () => {
    expect(flashErrorText("Ring 070-123 45 67 och uppge ditt lösenord", KNOWN)).toBe(GENERIC_FLASH_ERRORS.fel);
    expect(flashErrorText("okand-kod", KNOWN)).toBe(GENERIC_FLASH_ERRORS.fel);
    expect(flashErrorText("constructor", KNOWN)).toBe(GENERIC_FLASH_ERRORS.fel);
    expect(flashErrorText("__proto__", KNOWN)).toBe(GENERIC_FLASH_ERRORS.fel);
  });

  it("tar första värdet om parametern finns flera gånger, och inget alls utan kod", () => {
    expect(flashErrorText(["krockar", "x"], KNOWN)).toBe(KNOWN.krockar);
    expect(flashErrorText(undefined, KNOWN)).toBeUndefined();
    expect(flashErrorText("", KNOWN)).toBeUndefined();
  });
});
