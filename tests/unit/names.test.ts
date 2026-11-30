import { describe, expect, it } from "vitest";
import { genitive } from "@/domain/names";

describe("genitive", () => {
  it("lägger till s, utom efter s, x och z", () => {
    expect(genitive("Erik")).toBe("Eriks");
    expect(genitive("Elis")).toBe("Elis");
    expect(genitive("Max")).toBe("Max");
    expect(genitive("Alex")).toBe("Alex");
    expect(genitive("Dan Deltid")).toBe("Dan Deltids");
    expect(genitive("Anders Lars")).toBe("Anders Lars");
    expect(genitive(" Greta ")).toBe("Gretas");
  });
});
