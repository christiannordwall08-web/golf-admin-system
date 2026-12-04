import { describe, expect, it } from "vitest";
import { BLUR_THRESHOLD, isBlurry, laplacianVariance, parseSharpness, rgbaToGray, sampleSize } from "@/domain/image-sharpness";

const W = 40;
const H = 40;
/** Rutmönster (skarpa kanter) och samma mönster utsmetat (mjuka övergångar). */
const checker = () => Uint8Array.from({ length: W * H }, (_, i) => ((Math.floor((i % W) / 4) + Math.floor(i / W / 4)) % 2 ? 255 : 0));
function boxBlur(g: Uint8Array, r: number): Uint8Array {
  const out = new Uint8Array(g.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0, n = 0;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < W && yy < H) { s += g[yy * W + xx]; n++; }
    }
    out[y * W + x] = Math.round(s / n);
  }
  return out;
}

describe("oskärpekontroll", () => {
  it("en skarp bild får högt värde, samma bild utsmetad lågt", () => {
    const sharp = laplacianVariance(checker(), W, H);
    const blurred = laplacianVariance(boxBlur(boxBlur(checker(), 3), 3), W, H);
    expect(sharp).toBeGreaterThan(BLUR_THRESHOLD * 10);
    expect(blurred).toBeLessThan(sharp / 10);
    expect(isBlurry(sharp)).toBe(false);
  });

  it("en helt jämn yta är suddig (inga kanter), en saknad mätning är aldrig suddig", () => {
    expect(laplacianVariance(new Uint8Array(W * H).fill(128), W, H)).toBe(0);
    expect(isBlurry(0)).toBe(true);
    expect(isBlurry(null)).toBe(false);
    expect(isBlurry(undefined)).toBe(false);
  });

  it("gråskala ur RGBA och nedskalning", () => {
    expect([...rgbaToGray(Uint8Array.from([255, 255, 255, 255, 0, 0, 0, 255]), 2, 1)]).toEqual([255, 0]);
    expect(() => rgbaToGray(new Uint8Array(3), 1, 1)).toThrow();
    expect(sampleSize(4000, 3000)).toEqual({ width: 800, height: 600 });
    expect(sampleSize(300, 200)).toEqual({ width: 300, height: 200 });
  });

  it("tolkar formulärets värde försiktigt", () => {
    expect(parseSharpness("123")).toBe(123);
    expect(parseSharpness("")).toBeNull();
    expect(parseSharpness("-1")).toBeNull();
    expect(parseSharpness("1e9")).toBeNull();
    expect(parseSharpness(null)).toBeNull();
  });
});
