import { cellToBoundary, cellToLatLng } from "h3-js";
import type { Feature, FeatureCollection } from "geojson";
import { db } from "./db";

// Grid-operations queries. Assets are real Overture/OSM power infrastructure;
// outages/crews are the seeded storm (disclosed as simulated in the UI).

// Org-wide memory sessions: institutional site history any session can recall.
// Must match web/scripts/seed-grid.mts.
export const ORG_SESSION: Record<string, string> = {
  toronto: "00000000-0000-4000-8000-000000000001",
  portland: "00000000-0000-4000-8000-000000000002",
};

export const GRID_CITIES = ["toronto", "portland"] as const;
export type GridCity = (typeof GRID_CITIES)[number];

const int8ToHex = (id: string) => BigInt(id).toString(16);

export async function assetsGeoJSON(city: string, classes?: string[]) {
  const { rows } = await db.query<{
    name: string | null; class: string; geom_type: string; gj: string;
    lon: number; lat: number;
  }>(
    `SELECT name, class, geom_type, ST_AsGeoJSON(geog) AS gj, lon, lat
     FROM assets WHERE city = $1 ${classes?.length ? "AND class = ANY($2)" : ""}`,
    classes?.length ? [city, classes] : [city],
  );
  let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
  const features: Feature[] = rows.map((r, idx) => {
    if (r.lon < xmin) xmin = r.lon;
    if (r.lon > xmax) xmax = r.lon;
    if (r.lat < ymin) ymin = r.lat;
    if (r.lat > ymax) ymax = r.lat;
    return {
      type: "Feature",
      geometry: JSON.parse(r.gj),
      properties: { name: r.name, class: r.class, geomType: r.geom_type, idx },
    };
  });
  return {
    geojson: { type: "FeatureCollection", features } as FeatureCollection,
    bbox: [xmin, ymin, xmax, ymax] as [number, number, number, number],
    rowCount: rows.length,
  };
}

export async function outagesGeoJSON(city: string) {
  const { rows } = await db.query<{
    id: string; lon: number; lat: number; note: string | null; status: string;
    asset_name: string | null;
  }>(
    `SELECT o.id, o.lon, o.lat, o.note, o.status, a.name AS asset_name
     FROM outages o LEFT JOIN assets a ON a.id = o.asset_id
     WHERE o.city = $1 AND o.status <> 'restored'
     ORDER BY o.reported_at ASC`,
    [city],
  );
  return {
    rowCount: rows.length,
    geojson: {
      type: "FeatureCollection",
      features: rows.map((r, idx) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [r.lon, r.lat] },
        properties: { note: r.note, status: r.status, feeder: r.asset_name, idx },
      })),
    } as FeatureCollection,
  };
}

export type OutageCluster = {
  feeder: string;
  outages: number;
  residents: number;
  hospitals: number;
  impact: number;
  locality: string | null;
  lon: number;
  lat: number;
};

// Clusters = open outages grouped by their feeder, scored by residents affected
// (population of the outage cells) with a critical-customer boost. Absent
// population stays absent — never counted as zero people.
export async function outageClusters(city: string): Promise<OutageCluster[]> {
  const { rows } = await db.query<OutageCluster & { residents: number | null }>(
    `WITH o AS (
       SELECT a.name AS feeder, o.h3_8, a.lon, a.lat
       FROM outages o JOIN assets a ON a.id = o.asset_id
       WHERE o.city = $1 AND o.status = 'open'
     ),
     hosp AS (
       SELECT h3_8, count(*)::FLOAT8 AS n FROM places
       WHERE city = $1 AND category IN ('hospital','doctor','emergency_room','nursing_home','assisted_living_facility')
       GROUP BY h3_8
     )
     SELECT o.feeder,
            count(*)::INT8::FLOAT8 AS outages,
            round(sum(coalesce(cs.population, 0.0)))::FLOAT8 AS residents,
            coalesce(sum(h.n), 0.0) AS hospitals,
            round(count(*)::FLOAT8 * (1.0::FLOAT8 + coalesce(sum(cs.population), 0.0) / 10000.0::FLOAT8)
                  * (1.0::FLOAT8 + 0.5::FLOAT8 * least(coalesce(sum(h.n), 0.0), 4.0::FLOAT8)))::FLOAT8 AS impact,
            max(d.locality) AS locality,
            avg(o.lon)::FLOAT8 AS lon, avg(o.lat)::FLOAT8 AS lat
     FROM o
     LEFT JOIN cell_stats cs ON cs.city = $1 AND cs.h3_8 = o.h3_8
     LEFT JOIN hosp h ON h.h3_8 = o.h3_8
     LEFT JOIN districts d ON d.city = $1 AND d.h3_8 = o.h3_8
     GROUP BY o.feeder
     ORDER BY impact DESC, o.feeder ASC`,
    [city],
  );
  return rows;
}

// Impact choropleth: only cells carrying open outages (focused, not city-wide).
export async function impactGeoJSON(city: string) {
  const { rows } = await db.query<{
    h3_8: string; outages: string; population: number | null; locality: string | null;
  }>(
    `SELECT o.h3_8, count(*)::INT8 AS outages, cs.population, d.locality
     FROM outages o
     LEFT JOIN cell_stats cs ON cs.city = $1 AND cs.h3_8 = o.h3_8
     LEFT JOIN districts d ON d.city = $1 AND d.h3_8 = o.h3_8
     WHERE o.city = $1 AND o.status = 'open'
     GROUP BY o.h3_8, cs.population, d.locality`,
    [city],
  );
  return {
    rowCount: rows.length,
    geojson: {
      type: "FeatureCollection",
      features: rows.map((r, i) => ({
        type: "Feature",
        geometry: { type: "Polygon", coordinates: [cellToBoundary(int8ToHex(r.h3_8), true)] },
        properties: {
          outages: Number(r.outages),
          residents: r.population != null ? Math.round(r.population) : null,
          locality: r.locality,
          dist: i,
        },
      })),
    } as FeatureCollection,
  };
}

export async function findAssetByName(city: string, name: string) {
  const { rows } = await db.query<{ id: string; name: string; lon: number; lat: number; class: string }>(
    `SELECT id, name, lon, lat, class FROM assets
     WHERE city = $1 AND name ILIKE '%' || $2 || '%'
     ORDER BY (name = $2) DESC, length(name) ASC LIMIT 1`,
    [city, name],
  );
  return rows[0] ?? null;
}

export async function crewsForCity(city: string) {
  const { rows } = await db.query<{ id: string; name: string; depot_lon: number; depot_lat: number }>(
    "SELECT id, name, depot_lon, depot_lat FROM crews WHERE city = $1 ORDER BY name",
    [city],
  );
  return rows;
}

export function crewsGeoJSON(crews: { name: string; depot_lon: number; depot_lat: number }[]) {
  return {
    type: "FeatureCollection",
    features: crews.map((c, idx) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [c.depot_lon, c.depot_lat] },
      properties: { name: c.name, idx },
    })),
  } as FeatureCollection;
}

export async function clearancesGeoJSON(city: string) {
  const { rows } = await db.query<{ crew: string; ends_at: string; gj: string; name: string | null }>(
    `SELECT c.crew, c.ends_at::TEXT AS ends_at, ST_AsGeoJSON(a.geog) AS gj, a.name
     FROM clearances c
     JOIN clearance_points cp ON cp.clearance_id = c.id
     JOIN assets a ON a.id = cp.asset_id
     WHERE c.city = $1 AND c.status = 'active' AND c.ends_at > now()`,
    [city],
  );
  return {
    rowCount: rows.length,
    geojson: {
      type: "FeatureCollection",
      features: rows.map((r, idx) => ({
        type: "Feature",
        geometry: JSON.parse(r.gj),
        properties: { crew: r.crew, endsAt: r.ends_at, name: r.name, idx },
      })),
    } as FeatureCollection,
  };
}

export function cellCenterOf(h3_8: string) {
  const [lat, lng] = cellToLatLng(int8ToHex(h3_8));
  return { lon: lng, lat };
}
