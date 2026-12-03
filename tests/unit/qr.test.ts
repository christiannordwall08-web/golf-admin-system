import { describe, expect, it } from "vitest";
import { QR_MAX_BYTES, qrMatrix, qrSvg } from "@/lib/qr";

const URL = "https://golf.example.se/bollplockare/checka/k3Jf9sLq0Zx7VbN2mT5yRw8c";

/** Formatbitarna (15 bit) runt övre vänstra sökmönstret, i läsordning. */
function readFormat(m: boolean[][]): number {
  const n = m.length;
  const bits: boolean[] = [];
  for (let i = 0; i <= 5; i++) bits.push(m[i][8]);
  bits.push(m[7][8], m[8][8], m[8][7]);
  for (let i = 9; i < 15; i++) bits.push(m[8][14 - i]);
  void n;
  return bits.reduce((v, b, i) => v | ((b ? 1 : 0) << i), 0);
}

describe("QR-kod", () => {
  it("har rätt storlek för texten (version växer med längden)", () => {
    expect(qrMatrix("x").length).toBe(21);
    expect(qrMatrix(URL).length).toBe(37); // version 5
    expect(qrMatrix("a".repeat(QR_MAX_BYTES)).length).toBe(57); // version 10
  });

  it("har tre sökmönster, tidsmönster och den mörka modulen", () => {
    const m = qrMatrix(URL);
    const n = m.length;
    for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
      expect(m[y][x] && m[y][x + 6] && m[y + 6][x] && m[y + 6][x + 6]).toBe(true); // hörnen i ringen
      expect(m[y + 3][x + 3]).toBe(true); // mitten
      expect(m[y + 1][x + 1]).toBe(false); // ljus ring innanför
    }
    for (let i = 8; i < n - 8; i++) expect(m[6][i]).toBe(i % 2 === 0); // tidsmönster
    expect(m[n - 8][8]).toBe(true); // mörk modul
  });

  it("formatbitarna är en giltig BCH-kod för nivå M", () => {
    const f = readFormat(qrMatrix(URL)) ^ 0x5412;
    // Giltiga formatord har resten 0 vid division med generatorpolynomet 0x537.
    let rem = f;
    for (let i = 14; i >= 10; i--) if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
    expect(rem).toBe(0);
    expect(f >>> 13).toBe(0); // nivå M = 00
  });

  it("ger samma kod varje gång och olika kod för olika text", () => {
    expect(qrMatrix(URL)).toEqual(qrMatrix(URL));
    expect(qrMatrix(URL)).not.toEqual(qrMatrix(`${URL}x`));
  });

  it("avvisar för lång text", () => {
    expect(() => qrMatrix("a".repeat(QR_MAX_BYTES + 1))).toThrow(/för lång/);
  });

  it("SVG:n är giltig, har tyst zon och skickar inte vidare farliga tecken i etiketten", () => {
    const svg = qrSvg(URL, { label: 'Skylt <script>"&' });
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('viewBox="0 0 45 45"'); // 37 + 2 × 4
    expect(svg).not.toContain("<script");
    expect(svg).toContain('aria-label="Skylt script"');
  });
});
