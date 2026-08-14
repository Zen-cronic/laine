import { cellToBoundary, cellToLatLng } from "h3-js";
import type { Feature, FeatureCollection } from "geojson";
import { db } from "./db";

// The GAP score, defined once (see scripts/00_spike.sql probe 7 for the
// verified query shape and its measured cost):
//   gap = demand × (100 − supply_n)/100
// demand = equal-weight mean over MEASURED axes only; p95 normalization per
// city×category at query time over measured cells only (FILTER clause);
// absent ≠ zero — NULL axes propagate and their JSON keys are omitted.
//
// Lenses swap ONLY the ORDER BY, from this allowlist — never interpolate user
// input into SQL. Every branch ends in the h3_8 tiebreak → total order.
export const LENSES = {
  balanced: "gap DESC, population DESC NULLS LAST, h3_8 ASC",
  demand: "demand DESC, gap DESC, h3_8 ASC",
  low_competition: "sup_n ASC, gap DESC, h3_8 ASC",
  worst: "sup_n DESC, gap ASC, h3_8 ASC",
} as const;
export type Lens = keyof typeof LENSES;

const SCORING_CTE = `
WITH candidates AS (
  SELECT h3_8, population, capacity_m2, addr_count::FLOAT8 AS addr_count
  FROM cell_stats WHERE city = $1 AND population > 0
),
supply AS (
  SELECT n.h3_8, count(*)::FLOAT8 AS competitors
  FROM cell_neighbors n JOIN places p ON p.h3_8 = n.nbr_h3_8
  WHERE p.city = $1 AND p.category = $2
    AND n.h3_8 IN (SELECT h3_8 FROM candidates)
  GROUP BY n.h3_8
),
p95 AS (
  SELECT
    percentile_cont(0.95) WITHIN GROUP (ORDER BY population)  FILTER (WHERE population  IS NOT NULL) AS pop_p95,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY capacity_m2) FILTER (WHERE capacity_m2 IS NOT NULL) AS cap_p95,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY addr_count)  FILTER (WHERE addr_count  IS NOT NULL) AS addr_p95,
    (SELECT COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY competitors), 1.0) FROM supply) AS sup_p95
  FROM candidates
),
normed AS (
  SELECT c.h3_8, c.population, q.pop_p95, q.sup_p95,
    least(100.0::FLOAT8, 100.0::FLOAT8 * c.population  / greatest(q.pop_p95,  1.0)::FLOAT8) AS pop_n,
    least(100.0::FLOAT8, 100.0::FLOAT8 * c.capacity_m2 / greatest(q.cap_p95,  1.0)::FLOAT8) AS cap_n,  -- NULL propagates
    least(100.0::FLOAT8, 100.0::FLOAT8 * c.addr_count  / greatest(q.addr_p95, 1.0)::FLOAT8) AS addr_n, -- NULL propagates
    least(100.0::FLOAT8, 100.0::FLOAT8 * coalesce(s.competitors, 0.0) / greatest(q.sup_p95, 1.0)::FLOAT8) AS sup_n,
    coalesce(s.competitors, 0.0)::INT8 AS competitors
  FROM candidates c CROSS JOIN p95 q LEFT JOIN supply s USING (h3_8)
),
scored AS (
  SELECT h3_8, population, competitors, pop_n, cap_n, addr_n, sup_n, pop_p95, sup_p95,
    -- demand = equal-weight mean over MEASURED axes only (absent ≠ zero)
    (coalesce(pop_n, 0.0) + coalesce(cap_n, 0.0) + coalesce(addr_n, 0.0))
      / greatest((pop_n IS NOT NULL)::INT + (cap_n IS NOT NULL)::INT + (addr_n IS NOT NULL)::INT, 1)::FLOAT8 AS demand
  FROM normed
),
final_scored AS (
  SELECT *, demand * (100.0::FLOAT8 - sup_n) / 100.0::FLOAT8 AS gap FROM scored
)
`;

export type ScoredCell = {
  h3_8: string; // INT8 arrives as string from node-pg
  population: number;
  competitors: string;
  pop_n: number;
  cap_n: number | null; // NULL = axis unmeasured for this cell
  addr_n: number | null;
  sup_n: number;
  demand: number;
  gap: number;
  locality: string | null;
};

export async function scoreCells(city: string, category: string) {
  const { rows } = await db.query<ScoredCell & { pop_p95: number; sup_p95: number }>(
    `${SCORING_CTE}
     SELECT s.*, d.locality FROM final_scored s
     LEFT JOIN districts d ON d.city = $1 AND d.h3_8 = s.h3_8
     ORDER BY gap DESC, s.h3_8 ASC`,
    [city, category],
  );
  const scale =
    rows.length > 0
      ? { popP95: rows[0].pop_p95, supP95: rows[0].sup_p95 }
      : { popP95: 1, supP95: 1 };
  return { rows, scale };
}

export async function rankCells(city: string, category: string, count: number, lens: Lens) {
  const { rows } = await db.query<ScoredCell>(
    `${SCORING_CTE}
     SELECT s.h3_8, s.population, s.competitors, s.pop_n, s.cap_n, s.addr_n, s.sup_n, s.demand, s.gap, d.locality
     FROM final_scored s
     LEFT JOIN districts d ON d.city = $1 AND d.h3_8 = s.h3_8
     ORDER BY ${LENSES[lens]}
     LIMIT $3`,
    [city, category, count],
  );
  return rows;
}

export async function findCompetitorRows(city: string, category: string) {
  const { rows } = await db.query<{ name: string | null; lon: number; lat: number }>(
    "SELECT name, lon, lat FROM places WHERE city = $1 AND category = $2",
    [city, category],
  );
  return rows;
}

export async function countCategory(city: string, category: string) {
  const { rows } = await db.query<{ n: string }>(
    "SELECT count(*)::INT8 AS n FROM places WHERE city = $1 AND category = $2",
    [city, category],
  );
  return Number(rows[0].n);
}

// Suggest close category names when the requested one has no rows (Overture's
// taxonomy is specific: 'bakery', 'coffee_shop', 'gym', …).
export async function similarCategories(city: string, category: string) {
  const { rows } = await db.query<{ category: string; n: string }>(
    `SELECT category, count(*)::INT8 AS n FROM places
     WHERE city = $1 AND category ILIKE '%' || $2 || '%'
     GROUP BY category ORDER BY n DESC LIMIT 8`,
    [city, category],
  );
  return rows.map((r) => ({ category: r.category, count: Number(r.n) }));
}

// GeoJSON assembly is TS-side (node-pg returns rows; no SQL string surgery).
export function pointsToGeoJSON(
  rows: { name: string | null; lon: number; lat: number }[],
): { geojson: FeatureCollection; bbox: [number, number, number, number] } {
  let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
  const features: Feature[] = rows.map((r, idx) => {
    if (r.lon < xmin) xmin = r.lon;
    if (r.lon > xmax) xmax = r.lon;
    if (r.lat < ymin) ymin = r.lat;
    if (r.lat > ymax) ymax = r.lat;
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: [r.lon, r.lat] },
      properties: { name: r.name, idx },
    };
  });
  return { geojson: { type: "FeatureCollection", features }, bbox: [xmin, ymin, xmax, ymax] };
}

const int8ToHex = (id: string) => BigInt(id).toString(16);

export function cellsToGeoJSON(rows: ScoredCell[]): FeatureCollection {
  // dist drives the reveal wave: every animation advances on something real —
  // here, the cell's rank in the score, so the surface fills best-first.
  return {
    type: "FeatureCollection",
    features: rows.map((r, i) => ({
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [cellToBoundary(int8ToHex(r.h3_8), true)],
      },
      properties: {
        h3: r.h3_8,
        gap: Math.round(r.gap * 10) / 10,
        dem: Math.round(r.demand),
        pop_n: Math.round(r.pop_n),
        sup_n: Math.round(r.sup_n),
        competitors: Number(r.competitors),
        locality: r.locality,
        dist: i,
      },
    })),
  };
}

export function picksToGeoJSON(rows: ScoredCell[]): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: rows.map((r, i) => {
      const [lat, lng] = cellToLatLng(int8ToHex(r.h3_8));
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [lng, lat] },
        properties: {
          rank: i + 1,
          gap: Math.round(r.gap * 10) / 10,
          competitors: Number(r.competitors),
          locality: r.locality,
        },
      };
    }),
  };
}

export function cellCenter(h3_8: string): { lon: number; lat: number } {
  const [lat, lng] = cellToLatLng(int8ToHex(h3_8));
  return { lon: lng, lat };
}
