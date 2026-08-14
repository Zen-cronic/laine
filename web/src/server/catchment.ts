import type { Feature, FeatureCollection, Polygon } from "geojson";
import { cellToLatLng } from "h3-js";
import { db } from "./db";

// Walk catchments via local Valhalla (OSM extracts), computed ON DEMAND per
// pick: a tool call can reach the router mid-conversation, so only the picks
// actually under discussion get routed — no precomputed isochrone tables.
const VALHALLA_URL = process.env.VALHALLA_URL ?? "http://localhost:8002";

export async function walkIsochrone(
  lon: number,
  lat: number,
  minutes: number,
  costing: "pedestrian" | "auto" | "truck" = "pedestrian",
): Promise<Feature<Polygon> | null> {
  try {
    const res = await fetch(`${VALHALLA_URL}/isochrone`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        locations: [{ lat, lon }],
        costing,
        contours: [{ time: minutes }],
        polygons: true,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const fc = (await res.json()) as FeatureCollection;
    const poly = fc.features.find((f) => f.geometry.type === "Polygon");
    return (poly as Feature<Polygon>) ?? null;
  } catch {
    return null;
  }
}

// Residents inside the contour: ray-cast the ~2k city cell centers against the
// isochrone ring in TS — no geometry column needed on the population table.
function inRing(ring: number[][], lon: number, lat: number) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}

export async function residentsWithin(city: string, contour: Feature<Polygon>) {
  const ring = contour.geometry.coordinates[0];
  const { rows } = await db.query<{ h3_8: string; population: number }>(
    "SELECT h3_8, population FROM cell_stats WHERE city = $1 AND population > 0",
    [city],
  );
  let total = 0;
  for (const r of rows) {
    const [lat, lng] = cellToLatLng(BigInt(r.h3_8).toString(16));
    if (inRing(ring, lng, lat)) total += r.population;
  }
  return Math.round(total);
}
