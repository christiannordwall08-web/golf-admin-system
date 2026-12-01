import { describe, expect, it } from "vitest";
import { parseAreaInput } from "@/modules/bollplockare/domain/area-input";

const SQUARE = [[59.4, 18.0], [59.4, 18.002], [59.401, 18.002], [59.401, 18.0]];

describe("parseAreaInput", () => {
  it("lista med [lat, lng]-par blir en polygon, och en avslutande upprepning av första punkten tas bort", () => {
    const open = parseAreaInput(JSON.stringify(SQUARE));
    const closed = parseAreaInput(JSON.stringify([...SQUARE, SQUARE[0]]));
    expect(open).toMatchObject({ ok: true, rings: [SQUARE] });
    expect(closed).toEqual(open);
  });

  it("filformatet { polygons } och flera delområden", () => {
    expect(parseAreaInput(JSON.stringify({ polygons: [SQUARE] }))).toMatchObject({ ok: true, rings: [SQUARE] });
    const second = SQUARE.map(([la, lo]) => [la + 0.01, lo]);
    const r = parseAreaInput(JSON.stringify([SQUARE, second]));
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.rings).toHaveLength(2);
  });

  it("GeoJSON har [lng, lat] och vänds: Polygon, Feature, FeatureCollection och MultiPolygon", () => {
    const lngLat = SQUARE.map(([la, lo]) => [lo, la]);
    const polygon = { type: "Polygon", coordinates: [[...lngLat, lngLat[0]]] };
    expect(parseAreaInput(JSON.stringify(polygon))).toMatchObject({ ok: true, rings: [SQUARE] });
    expect(parseAreaInput(JSON.stringify({ type: "Feature", properties: {}, geometry: polygon }))).toMatchObject({ ok: true, rings: [SQUARE] });
    expect(parseAreaInput(JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", geometry: polygon }] }))).toMatchObject({ ok: true, rings: [SQUARE] });
    expect(parseAreaInput(JSON.stringify({ type: "MultiPolygon", coordinates: [polygon.coordinates, polygon.coordinates] }))).toMatchObject({ ok: true });
  });

  it("avvisar ogiltig JSON, okända format och ogiltiga polygoner med ett begripligt meddelande", () => {
    expect(parseAreaInput("inte json")).toMatchObject({ ok: false, message: expect.stringContaining("JSON") });
    expect(parseAreaInput("{\"a\": 1}")).toMatchObject({ ok: false, message: expect.stringContaining("Känner inte igen") });
    expect(parseAreaInput("[1, 2, 3]")).toMatchObject({ ok: false });
    expect(parseAreaInput("[[59.4, 18.0], [59.4, 18.002]]")).toMatchObject({ ok: false }); // färre än tre hörn
    expect(parseAreaInput(JSON.stringify([[91, 18], [91, 19], [92, 19]]))).toMatchObject({ ok: false }); // latitud utanför jorden
    expect(parseAreaInput(JSON.stringify([[59.4, 18.0], [59.401, 18.002], [59.4, 18.002], [59.401, 18.0]]))).toMatchObject({ ok: false }); // korsar sig själv
  });
});
