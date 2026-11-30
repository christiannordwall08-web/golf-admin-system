import { type Ring, parseRings } from "./geo";

/**
 * Läser in koordinater som Admin klistrat in till ett arbetsområde. Godtar tre vanliga format:
 *  1. Hörn som [lat, lng]-par: [[59.4,18.0],[59.5,18.1],...] (en polygon) eller en lista av sådana (flera delområden).
 *  2. Filformatet vi själva använder: { "polygons": [[[lat,lng],...]] }.
 *  3. GeoJSON (Polygon, MultiPolygon, Feature eller FeatureCollection), där koordinater är [lng, lat] och vänds här.
 * Ringen slutas gärna med samma punkt som den börjar på (GeoJSON och OpenStreetMap gör så), den sista punkten tas bort.
 * Resultatet valideras med samma regler som när området sparas, men sparas inte här.
 */
export function parseAreaInput(text: string): { ok: true; rings: Ring[] } | { ok: false; message: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, message: "Texten är inte giltig JSON. Klistra in koordinaterna exakt som de står, inklusive hakparenteser." };
  }
  const raw = extract(value);
  if (!raw) return { ok: false, message: "Känner inte igen formatet. Använd en lista med [lat, lng]-par, { \"polygons\": [...] } eller GeoJSON." };
  const rings = raw.map((r) => closeless(r));
  const parsed = parseRings(rings);
  return parsed.ok ? { ok: true, rings: parsed.rings } : { ok: false, message: parsed.message };
}

type Pair = [number, number];

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPair = (v: unknown): v is [number, number, ...unknown[]] => Array.isArray(v) && v.length >= 2 && isNum(v[0]) && isNum(v[1]);
const isRingOfPairs = (v: unknown): v is unknown[][] => Array.isArray(v) && v.length > 0 && v.every(isPair);

/** Plockar ut hörnlistor som [lat, lng]. Null om formatet inte känns igen. */
function extract(v: unknown): Pair[][] | null {
  if (Array.isArray(v)) {
    if (isRingOfPairs(v)) return [v.map((p) => [p[0] as number, p[1] as number])];
    if (v.length > 0 && v.every(isRingOfPairs)) return (v as unknown[][][]).map((r) => r.map((p) => [p[0] as number, p[1] as number]));
    return null;
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("polygons" in o) return extract(o.polygons);
    // GeoJSON: koordinater är [lng, lat]
    const geo = geoRings(o);
    if (geo) return geo;
  }
  return null;
}

function geoRings(o: Record<string, unknown>): Pair[][] | null {
  const swap = (ring: unknown): Pair[] | null => (isRingOfPairs(ring) ? ring.map((p) => [p[1] as number, p[0] as number]) : null);
  switch (o.type) {
    case "Polygon": {
      const outer = Array.isArray(o.coordinates) ? swap(o.coordinates[0]) : null;
      return outer ? [outer] : null;
    }
    case "MultiPolygon": {
      if (!Array.isArray(o.coordinates)) return null;
      const out = o.coordinates.map((poly) => (Array.isArray(poly) ? swap(poly[0]) : null));
      return out.length > 0 && out.every(Boolean) ? (out as Pair[][]) : null;
    }
    case "Feature":
      return o.geometry && typeof o.geometry === "object" ? geoRings(o.geometry as Record<string, unknown>) : null;
    case "FeatureCollection": {
      if (!Array.isArray(o.features)) return null;
      const all = o.features.flatMap((f) => (f && typeof f === "object" ? (geoRings(f as Record<string, unknown>) ?? []) : []));
      return all.length > 0 ? all : null;
    }
    default:
      return null;
  }
}

/** Tar bort en avslutande upprepning av första punkten. */
function closeless(ring: Pair[]): Pair[] {
  const first = ring[0];
  const last = ring[ring.length - 1];
  return ring.length > 1 && first[0] === last[0] && first[1] === last[1] ? ring.slice(0, -1) : ring;
}
