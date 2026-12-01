/**
 * Läser in rangens arbetsområde (GPS-polygon) i den LOKALA utvecklingsdatabasen. Vägrar köra i production eller mot icke-lokal databas.
 *
 *   npm run db:import-area -- --osm-way 81657070            # hämtar polygonen från OpenStreetMap (gratis, en enda förfrågan)
 *   npm run db:import-area -- .local/omrade/range.json      # egen fil: { "polygons": [[[lat,lng], ...]], "marginMeters": 40,
 *                                                                #            "closeTime": "20:00", "weekendCloseTime": "19:00" }  (de två sista är valfria)
 *
 * Valfria flaggor: --margin <meter>  --close-time HH:mm  --weekend-close-time HH:mm
 *   --if-missing   gör ingenting (varken område eller tider) om ett område redan är inställt, så att allt Admin ändrat i gränssnittet består
 *
 * OpenStreetMap-polygoner är inritade av frivilliga (här efter flygbild) och är en UTGÅNGSPUNKT: kontrollera området på kartan
 * under Admin → Karta & arbetsområde och rita om det vid behov. Områdets koordinater skrivs aldrig in i koden, bara i databasen.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { type Pt, type Ring, parseRings } from "@/modules/bollplockare/domain/geo";
import { getSettings, getWorkArea, saveWorkArea, updateSettings } from "@/modules/bollplockare/server/settings";
import { createPrismaClient } from "@/server/db-client";
import { assertLocalDevelopment } from "@/server/local-guard";

type OsmElement = { type: "node" | "way"; id: number; lat?: number; lon?: number; nodes?: number[] };

async function polygonFromOsmWay(wayId: string): Promise<Ring[]> {
  if (!/^\d{1,12}$/.test(wayId)) throw new Error("--osm-way ska vara ett OpenStreetMap-id (siffror).");
  const res = await fetch(`https://api.openstreetmap.org/api/0.6/way/${wayId}/full.json`, { headers: { "User-Agent": "golf-admin-local-dev/1.0" } });
  if (!res.ok) throw new Error(`OpenStreetMap svarade ${res.status} för way ${wayId}.`);
  const { elements } = (await res.json()) as { elements: OsmElement[] };
  const way = elements.find((e) => e.type === "way");
  if (!way?.nodes) throw new Error(`Hittade ingen linje med id ${wayId}.`);
  const byId = new Map(elements.filter((e) => e.type === "node").map((n) => [n.id, [n.lat!, n.lon!] as Pt]));
  const ring: Ring = way.nodes.map((id) => {
    const p = byId.get(id);
    if (!p) throw new Error(`Noden ${id} saknas i svaret.`);
    return p;
  });
  // OpenStreetMap upprepar första punkten sist. Vi lagrar ringen öppen.
  if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
  return [ring];
}

/** Ungefärlig yta (m²) och utsträckning (m) med enkel lokal projektion, bara för utskriften. */
function describe(rings: Ring[]): string {
  const [lat0] = rings[0][0];
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110_540;
  let area = 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const ring of rings) {
    const xy = ring.map(([la, lo]) => [lo * kx, la * ky] as const);
    for (let i = 0; i < xy.length; i++) {
      const [x1, y1] = xy[i];
      const [x2, y2] = xy[(i + 1) % xy.length];
      area += x1 * y2 - x2 * y1;
      minX = Math.min(minX, x1); maxX = Math.max(maxX, x1); minY = Math.min(minY, y1); maxY = Math.max(maxY, y1);
    }
  }
  return `${rings.reduce((n, r) => n + r.length, 0)} hörn, ca ${Math.round(Math.abs(area) / 2).toLocaleString("sv-SE")} m², ca ${Math.round(maxY - minY)} × ${Math.round(maxX - minX)} m (nord–syd × öst–väst)`;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL saknas.");
  assertLocalDevelopment(url);

  const osmWay = flag(args, "--osm-way");
  const file = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
  if (!osmWay && !file) throw new Error("Ange --osm-way <id> eller en JSON-fil, t.ex. npm run db:import-area -- --osm-way 81657070");

  let polygons: unknown;
  let fileTimes: { closeTime?: string; weekendCloseTime?: string } = {};
  let margin = Number(flag(args, "--margin") ?? "");
  if (osmWay) {
    polygons = await polygonFromOsmWay(osmWay);
  } else {
    const json = JSON.parse(readFileSync(file!, "utf8")) as { polygons: unknown; marginMeters?: number; closeTime?: string; weekendCloseTime?: string };
    polygons = json.polygons;
    fileTimes = { closeTime: json.closeTime, weekendCloseTime: json.weekendCloseTime };
    if (!Number.isFinite(margin) || margin <= 0) margin = json.marginMeters ?? 40;
  }
  if (!Number.isFinite(margin) || margin < 0) margin = 40;

  const parsed = parseRings(polygons);
  if (!parsed.ok) throw new Error(`Ogiltig polygon: ${parsed.message}`);

  const db = createPrismaClient(url);
  try {
    const admin = await db.user.findFirst({ where: { role: "ADMIN", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true } });
    if (!admin) throw new Error("Det finns inget admin-konto än. Starta npm run preview och skapa ett konto först.");
    const actor = { id: admin.id, role: "ADMIN" as const };

    const current = await getWorkArea(db);
    if (args.includes("--if-missing") && current.configured) {
      console.log("Arbetsområde finns redan, hoppar över.");
      return;
    }
    await saveWorkArea(db, actor, { polygons: parsed.rings, marginMeters: Math.round(margin), expectedVersion: current.version });
    console.log(`Arbetsområde sparat: ${describe(parsed.rings)}, marginal ${Math.round(margin)} m.`);

    const closeTime = flag(args, "--close-time") ?? fileTimes.closeTime;
    const weekendCloseTime = flag(args, "--weekend-close-time") ?? fileTimes.weekendCloseTime;
    if (closeTime || weekendCloseTime) {
      const s = await getSettings(db);
      await updateSettings(db, actor, { ...s, defaultCloseTime: closeTime ?? s.defaultCloseTime, weekendCloseTime: weekendCloseTime ?? s.weekendCloseTime });
      console.log(`Stängningstider: vardag ${closeTime ?? s.defaultCloseTime}, helg ${weekendCloseTime ?? s.weekendCloseTime ?? "samma"}.`);
    }
    console.log("Kontrollera området på kartan: Admin → Karta & arbetsområde.");
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
