import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_EDGE, fitWithin, isHeicLike, jpegFileName } from "@/lib/image-resize";

describe("nedskalning i webbläsaren – rena hjälpfunktioner", () => {
  it("längsta sidan blir högst maxEdge, proportionerna behålls och bilden förstoras aldrig", () => {
    expect(fitWithin(8000, 6000, DEFAULT_MAX_EDGE)).toEqual({ width: 2500, height: 1875 }); // 48 MP
    expect(fitWithin(6000, 8000, 2500)).toEqual({ width: 1875, height: 2500 }); // stående
    expect(fitWithin(16320, 12240, 2500)).toEqual({ width: 2500, height: 1875 }); // 200 MP
    expect(fitWithin(800, 600, 2500)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(100_000, 1, 2500)).toEqual({ width: 2500, height: 1 });
    expect(() => fitWithin(0, 10, 2500)).toThrow();
  });

  it("HEIC känns igen på typ eller filändelse", () => {
    expect(isHeicLike({ name: "IMG_1234.HEIC", type: "" })).toBe(true);
    expect(isHeicLike({ name: "bild", type: "image/heif" })).toBe(true);
    expect(isHeicLike({ name: "bild.jpg", type: "image/jpeg" })).toBe(false);
  });

  it("filnamnet får ändelsen .jpg", () => {
    expect(jpegFileName("IMG_1234.HEIC")).toBe("IMG_1234.jpg");
    expect(jpegFileName("kvitto.png")).toBe("kvitto.jpg");
    expect(jpegFileName("")).toBe("bild.jpg");
    expect(jpegFileName("utan-andelse")).toBe("utan-andelse.jpg");
  });
});
