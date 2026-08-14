// Snapshot the Ontario 511 REST API (keyless, throttle 10 calls/60s) into
// road_events. Live data with provenance: every row carries source, source_id,
// and fetched_at, so each on-screen event traces to a real fetch. UPSERT keeps
// re-runs idempotent and refreshes descriptions/timestamps.
//
//   DATABASE_URL=postgresql://root@localhost:26257/lane?sslmode=disable \
//     node scripts/33_ingest_511.mjs

import pg from "pg";
import { latLngToCell } from "h3-js";

const url = process.env.DATABASE_URL ?? "postgresql://root@localhost:26257/lane?sslmode=disable";
const pool = new pg.Pool({ connectionString: url, max: 2 });
const BASE = "https://511on.ca/api/v2/get";

const epoch = (s) => (s ? new Date(s * 1000).toISOString() : null);
const h8 = (lat, lon) => BigInt("0x" + latLngToCell(lat, lon, 8)).toString();

async function get(endpoint) {
  const res = await fetch(`${BASE}/${endpoint}?format=json`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`${endpoint}: HTTP ${res.status}`);
  return res.json();
}

// Each mapper returns rows in road_events column order (see COLS below), or
// null to skip entries without coordinates.
const FEEDS = [
  {
    endpoint: "event",
    map: (e) =>
      e.Latitude == null || e.Longitude == null
        ? null
        : {
            source: "ontario511:event",
            source_id: String(e.ID),
            kind: e.EventType ?? "event",
            roadway: e.RoadwayName,
            direction: e.DirectionOfTravel,
            description: e.Description,
            is_full_closure: Boolean(e.IsFullClosure),
            lanes_affected: e.LanesAffected,
            encoded_polyline: e.EncodedPolyline,
            lat: e.Latitude,
            lon: e.Longitude,
            starts_at: epoch(e.StartDate),
            ends_at: epoch(e.PlannedEndDate),
            updated_at: epoch(e.LastUpdated),
          },
  },
  {
    endpoint: "constructionprojects",
    map: (e) =>
      e.Latitude == null || e.Longitude == null
        ? null
        : {
            source: "ontario511:construction",
            source_id: String(e.ID),
            kind: e.EventType ?? "roadwork",
            roadway: e.RoadwayName,
            direction: e.DirectionOfTravel,
            description: e.Description,
            is_full_closure: Boolean(e.IsFullClosure),
            lanes_affected: e.LanesAffected,
            encoded_polyline: e.EncodedPolyline,
            lat: e.Latitude,
            lon: e.Longitude,
            starts_at: epoch(e.StartDate),
            ends_at: epoch(e.PlannedEndDate),
            updated_at: epoch(e.LastUpdated),
          },
  },
  {
    endpoint: "truckrestareas",
    map: (e) =>
      e.Latitude == null || e.Longitude == null
        ? null
        : {
            source: "ontario511:truckrestarea",
            source_id: `${e.Name}|${e.Roadway}|${e.Direction}`,
            kind: "truck_rest_area",
            roadway: e.Roadway,
            direction: e.Direction,
            description: `${e.Name} — ${e.Type}, ${e.Status}. Truck parking: ${e.TruckParking}. ${e.Location ?? ""}`.trim(),
            is_full_closure: false,
            lanes_affected: null,
            encoded_polyline: null,
            lat: e.Latitude,
            lon: e.Longitude,
            starts_at: null,
            ends_at: null,
            updated_at: null,
          },
  },
  {
    endpoint: "inspectionstations",
    map: (e) =>
      e.Latitude == null || e.Longitude == null
        ? null
        : {
            source: "ontario511:inspectionstation",
            source_id: String(e.Id),
            kind: "inspection_station",
            roadway: e.Highway,
            direction: e.Direction,
            description: `${e.Name}. ${e.Location ?? ""}`.trim(),
            is_full_closure: false,
            lanes_affected: null,
            encoded_polyline: null,
            lat: e.Latitude,
            lon: e.Longitude,
            starts_at: null,
            ends_at: null,
            updated_at: null,
          },
  },
];

const COLS = [
  "source", "source_id", "kind", "roadway", "direction", "description",
  "is_full_closure", "lanes_affected", "encoded_polyline",
  "geog", "lon", "lat", "h3_8", "starts_at", "ends_at", "updated_at",
];

for (const feed of FEEDS) {
  const raw = await get(feed.endpoint);
  const rows = raw.map(feed.map).filter(Boolean).map((r) => ({
    ...r,
    geog: `SRID=4326;POINT(${r.lon} ${r.lat})`,
    h3_8: h8(r.lat, r.lon),
  }));

  const BATCH = 500;
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const params = [];
    const tuples = chunk.map((row, r) => {
      const ph = COLS.map((c, j) => {
        params.push(row[c]);
        const n = r * COLS.length + j + 1;
        if (c === "geog") return `$${n}::GEOGRAPHY`;
        if (c === "h3_8") return `$${n}::INT8`;
        if (c.endsWith("_at")) return `$${n}::TIMESTAMPTZ`;
        return `$${n}`;
      });
      return `(${ph.join(",")})`;
    });
    await pool.query(
      `INSERT INTO road_events (${COLS.join(",")}) VALUES ${tuples.join(",")}
       ON CONFLICT (source, source_id) DO UPDATE SET
         kind = excluded.kind, roadway = excluded.roadway,
         direction = excluded.direction, description = excluded.description,
         is_full_closure = excluded.is_full_closure,
         lanes_affected = excluded.lanes_affected,
         encoded_polyline = excluded.encoded_polyline,
         geog = excluded.geog, lon = excluded.lon, lat = excluded.lat,
         h3_8 = excluded.h3_8, starts_at = excluded.starts_at,
         ends_at = excluded.ends_at, updated_at = excluded.updated_at,
         fetched_at = now()`,
      params,
    );
  }
  console.log(`${feed.endpoint}: upserted ${rows.length}`);
}

await pool.query("ANALYZE road_events");
const { rows: counts } = await pool.query(
  "SELECT source, count(*)::INT8 AS n, max(fetched_at)::TEXT AS fetched FROM road_events GROUP BY source ORDER BY source",
);
console.table(counts.map((r) => ({ source: r.source, n: Number(r.n), fetched: r.fetched })));
await pool.end();
