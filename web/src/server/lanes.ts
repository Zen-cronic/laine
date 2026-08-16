import { cellToBoundary, cellToLatLng } from "h3-js";
import type { Feature, FeatureCollection } from "geojson";
import { db } from "./db";

// Freight-operations queries. Facilities are real Overture logistics places;
// road events are live Ontario 511 snapshots; shipments/carriers/docks are the
// seeded exercise (disclosed as simulated in the UI). Demo DCs sit at cluster
// centroids, never at a real business.

// Org-wide memory session per city: lane knowledge any session can recall.
// Must match web/scripts/seed-lanes.mts.
export const ORG_SESSION: Record<string, string> = {
  toronto: "00000000-0000-4000-8000-000000000001",
};

export const LANE_CITIES = ["toronto"] as const;
export type LaneCity = (typeof LANE_CITIES)[number];

// Live-event bounding box per city (wider than the facility extract: the
// corridor network that feeds the city matters, not just its core).
const EVENT_BBOX: Record<string, [number, number, number, number]> = {
  toronto: [-80.4, 43.1, -78.4, 44.3],
};

const int8ToHex = (id: string) => BigInt(id).toString(16);

// A closure counts against a load only if it is in force RIGHT NOW and actually
// shuts a corridor. Three properties of the real Ontario 511 feed make the naive
// filter (`is_full_closure AND ends_at > now()`) badly wrong:
//   · `starts_at` is often days ahead — a project scheduled for Sunday would be
//     scored against a load whose SLA expires tonight.
//   · "full closure" on a ramp means all lanes *of the ramp*; 72 of 95 such rows
//     in a live GTA pull are ramp work, which closes no through lane.
//   · a recurring "Nightly" project's `ends_at` is the project end, not tonight's
//     window, so it reads as continuous for weeks.
// Filtering these leaves the closures a dispatcher would actually route around,
// and makes the result correctly time-of-day dependent.
const IN_FORCE_CLOSURE = `kind IN ('roadwork','accidentsAndIncidents')
         AND is_full_closure
         AND (starts_at IS NULL OR starts_at <= now())
         AND (ends_at IS NULL OR ends_at > now())
         AND description NOT ILIKE '%ramp%'
         AND (description NOT ILIKE '%nightly%'
              OR extract(hour FROM now() AT TIME ZONE 'America/Toronto') >= 21
              OR extract(hour FROM now() AT TIME ZONE 'America/Toronto') < 5)`;

export async function facilitiesGeoJSON(city: string, categories?: string[]) {
  const { rows } = await db.query<{
    name: string | null; category: string; lon: number; lat: number;
  }>(
    `SELECT name, category, lon, lat FROM facilities
     WHERE city = $1 ${categories?.length ? "AND category = ANY($2)" : ""}`,
    categories?.length ? [city, categories] : [city],
  );
  let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
  const features: Feature[] = rows.map((r, idx) => {
    if (r.lon < xmin) xmin = r.lon;
    if (r.lon > xmax) xmax = r.lon;
    if (r.lat < ymin) ymin = r.lat;
    if (r.lat > ymax) ymax = r.lat;
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: [r.lon, r.lat] },
      properties: { name: r.name, category: r.category, demo: r.category === "demo_dc", idx },
    };
  });
  return {
    geojson: { type: "FeatureCollection", features } as FeatureCollection,
    bbox: [xmin, ymin, xmax, ymax] as [number, number, number, number],
    rowCount: rows.length,
  };
}

export async function shipmentsGeoJSON(city: string) {
  const { rows } = await db.query<{
    id: string; lon: number; lat: number; status: string; commodity: string | null;
    value_cad: number | null; sla_at: string | null; note: string | null;
    carrier: string | null; dest: string | null;
  }>(
    `SELECT s.id, s.lon, s.lat, s.status, s.commodity, s.value_cad,
            s.sla_at::TEXT AS sla_at, s.note, c.name AS carrier, f.name AS dest
     FROM shipments s
     LEFT JOIN carriers c ON c.id = s.carrier_id
     LEFT JOIN facilities f ON f.id = s.dest_facility_id
     WHERE s.city = $1 AND s.status <> 'delivered'
     ORDER BY s.updated_at ASC`,
    [city],
  );
  return {
    rowCount: rows.length,
    geojson: {
      type: "FeatureCollection",
      features: rows.map((r, idx) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [r.lon, r.lat] },
        properties: {
          status: r.status, commodity: r.commodity,
          valueCad: r.value_cad != null ? Math.round(r.value_cad) : null,
          slaAt: r.sla_at, note: r.note, carrier: r.carrier, dest: r.dest, idx,
        },
      })),
    } as FeatureCollection,
  };
}

export async function roadEventsGeoJSON(city: string, opts: { liveOnly?: boolean } = {}) {
  const bbox = EVENT_BBOX[city];
  const kinds = opts.liveOnly
    ? ["roadwork", "accidentsAndIncidents"]
    : ["roadwork", "accidentsAndIncidents", "truck_rest_area", "inspection_station"];
  const { rows } = await db.query<{
    kind: string; roadway: string | null; direction: string | null;
    description: string | null; is_full_closure: boolean; lanes_affected: string | null;
    lon: number; lat: number; fetched_at: string;
  }>(
    `SELECT kind, roadway, direction, description, is_full_closure, lanes_affected,
            lon, lat, fetched_at::TEXT AS fetched_at
     FROM road_events
     WHERE kind = ANY($1)
       AND lon BETWEEN $2 AND $4 AND lat BETWEEN $3 AND $5
       AND (ends_at IS NULL OR ends_at > now())`,
    [kinds, ...bbox],
  );
  const fetchedAt = rows[0]?.fetched_at ?? null;
  return {
    rowCount: rows.length,
    fetchedAt,
    geojson: {
      type: "FeatureCollection",
      features: rows.map((r, idx) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [r.lon, r.lat] },
        properties: {
          kind: r.kind, roadway: r.roadway, direction: r.direction,
          description: r.description, closure: r.is_full_closure,
          lanesAffected: r.lanes_affected, fetchedAt: r.fetched_at, idx,
        },
      })),
    } as FeatureCollection,
  };
}

export type ExposureCluster = {
  roadway: string;
  direction: string | null;
  shipments: number;
  total_value: number;
  min_sla_hours: number | null;
  exposure: number;
  worst_event: string | null;
};

// At-risk = in-transit shipments within 5 km of a live full closure. Exposure
// weighs cargo value by SLA urgency. Absent values stay absent — a shipment
// with no declared value contributes no value, never a fabricated zero row.
export async function exposureClusters(city: string): Promise<ExposureCluster[]> {
  const { rows } = await db.query<ExposureCluster>(
    `WITH ev AS (
       SELECT id, roadway, direction, description, geog FROM road_events
       WHERE ${IN_FORCE_CLOSURE}
     ),
     hit AS (
       SELECT DISTINCT ON (s.id) s.id, s.value_cad, s.sla_at,
              ev.roadway, ev.direction, ev.description,
              ST_Distance(s.geog, ev.geog) AS dist_m
       FROM shipments s JOIN ev ON ST_DWithin(s.geog, ev.geog, 5000.0)
       WHERE s.city = $1 AND s.status = 'in_transit'
       ORDER BY s.id, ST_Distance(s.geog, ev.geog) ASC
     )
     SELECT roadway,
            direction,
            count(*)::INT8::FLOAT8 AS shipments,
            coalesce(sum(value_cad), 0.0)::FLOAT8 AS total_value,
            min(extract(epoch FROM (sla_at - now())) / 3600.0)::FLOAT8 AS min_sla_hours,
            round(coalesce(sum(value_cad), 0.0)::FLOAT8 / 10000.0
                  * (1.0::FLOAT8 + 4.0::FLOAT8 / greatest(1.0::FLOAT8,
                      coalesce(min(extract(epoch FROM (sla_at - now())) / 3600.0), 24.0)::FLOAT8)))::FLOAT8 AS exposure,
            max(description) AS worst_event
     FROM hit
     GROUP BY roadway, direction
     ORDER BY exposure DESC, roadway ASC`,
    [city],
  );
  return rows;
}

export type AtRiskShipment = {
  id: string;
  carrier: string | null;
  commodity: string | null;
  value_cad: number | null;
  sla_hours: number | null;
  dest: string | null;
  roadway: string;
  direction: string | null;
  event_description: string | null;
  event_id: string;
  lon: number;
  lat: number;
  event_lon: number;
  event_lat: number;
  dest_id: string | null;
  dest_lon: number | null;
  dest_lat: number | null;
};

export async function atRiskShipments(city: string): Promise<AtRiskShipment[]> {
  const { rows } = await db.query<AtRiskShipment>(
    `WITH ev AS (
       SELECT id, roadway, direction, description, geog, lon, lat FROM road_events
       WHERE ${IN_FORCE_CLOSURE}
     )
     SELECT DISTINCT ON (s.id) s.id, c.name AS carrier, s.commodity, s.value_cad,
            (extract(epoch FROM (s.sla_at - now())) / 3600.0)::FLOAT8 AS sla_hours,
            f.name AS dest, ev.roadway, ev.direction,
            ev.description AS event_description, ev.id AS event_id, s.lon, s.lat,
            ev.lon AS event_lon, ev.lat AS event_lat,
            f.id AS dest_id, f.lon AS dest_lon, f.lat AS dest_lat
     FROM shipments s
     JOIN ev ON ST_DWithin(s.geog, ev.geog, 5000.0)
     LEFT JOIN carriers c ON c.id = s.carrier_id
     LEFT JOIN facilities f ON f.id = s.dest_facility_id
     WHERE s.city = $1 AND s.status = 'in_transit'
     ORDER BY s.id, ST_Distance(s.geog, ev.geog) ASC`,
    [city],
  );
  return rows;
}

// Exposure choropleth: only cells carrying at-risk shipments (focused).
export async function exposureGeoJSON(city: string) {
  const { rows } = await db.query<{
    h3_8: string; shipments: string; total_value: number | null; locality: string | null;
  }>(
    `WITH ev AS (
       SELECT geog FROM road_events
       WHERE ${IN_FORCE_CLOSURE}
     ),
     hit AS (
       SELECT DISTINCT s.id, s.h3_8, s.value_cad
       FROM shipments s JOIN ev ON ST_DWithin(s.geog, ev.geog, 5000.0)
       WHERE s.city = $1 AND s.status = 'in_transit'
     )
     SELECT h.h3_8, count(*)::INT8 AS shipments,
            sum(h.value_cad)::FLOAT8 AS total_value, max(d.locality) AS locality
     FROM hit h
     LEFT JOIN districts d ON d.city = $1 AND d.h3_8 = h.h3_8
     GROUP BY h.h3_8`,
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
          shipments: Number(r.shipments),
          totalValueCad: r.total_value != null ? Math.round(r.total_value) : null,
          locality: r.locality,
          dist: i,
        },
      })),
    } as FeatureCollection,
  };
}

export async function findFacilityByName(city: string, name: string) {
  const { rows } = await db.query<{ id: string; name: string; lon: number; lat: number; category: string }>(
    `SELECT id, name, lon, lat, category FROM facilities
     WHERE city = $1 AND name ILIKE '%' || $2 || '%'
     ORDER BY (name = $2) DESC, (category = 'demo_dc') DESC, length(name) ASC LIMIT 1`,
    [city, name],
  );
  return rows[0] ?? null;
}

export async function docksFor(facilityId: string) {
  const { rows } = await db.query<{ id: string; name: string }>(
    "SELECT id, name FROM docks WHERE facility_id = $1 ORDER BY name",
    [facilityId],
  );
  return rows;
}

export async function carriersForCity(city: string) {
  const { rows } = await db.query<{ id: string; name: string; depot_lon: number; depot_lat: number }>(
    "SELECT id, name, depot_lon, depot_lat FROM carriers WHERE city = $1 ORDER BY name",
    [city],
  );
  return rows;
}

export function carriersGeoJSON(carriers: { name: string; depot_lon: number; depot_lat: number }[]) {
  return {
    type: "FeatureCollection",
    features: carriers.map((c, idx) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [c.depot_lon, c.depot_lat] },
      properties: { name: c.name, idx },
    })),
  } as FeatureCollection;
}

export async function bookingsGeoJSON(city: string) {
  const { rows } = await db.query<{
    carrier: string; window_start: string; window_end: string;
    dock: string; facility: string | null; lon: number; lat: number;
  }>(
    `SELECT b.carrier, b.window_start::TEXT AS window_start, b.window_end::TEXT AS window_end,
            d.name AS dock, f.name AS facility, f.lon, f.lat
     FROM dock_bookings b
     JOIN docks d ON d.id = b.dock_id
     JOIN facilities f ON f.id = d.facility_id
     WHERE f.city = $1 AND b.status = 'active' AND b.window_end > now()`,
    [city],
  );
  return {
    rowCount: rows.length,
    geojson: {
      type: "FeatureCollection",
      features: rows.map((r, idx) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [r.lon, r.lat] },
        properties: {
          carrier: r.carrier, dock: r.dock, facility: r.facility,
          windowStart: r.window_start, windowEnd: r.window_end, idx,
        },
      })),
    } as FeatureCollection,
  };
}

export function cellCenterOf(h3_8: string) {
  const [lat, lng] = cellToLatLng(int8ToHex(h3_8));
  return { lon: lng, lat };
}
