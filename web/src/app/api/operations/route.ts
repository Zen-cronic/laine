import { exposureGeoJSON, atRiskShipments, ORG_SESSION } from "@/server/lanes";
import { db } from "@/server/db";
import type { StackEntry } from "@/lib/operations";

// Named on screen in the hero strip. Derived from the same env switches the
// server actually reads, so the strip cannot credit a service we are not
// calling — a mocked provider renders as mocked.
async function describeStack(): Promise<StackEntry[]> {
  const embeddings = process.env.EMBEDDINGS_PROVIDER ?? "ollama";
  const screen = process.env.GUARDRAILS_PROVIDER ?? "mock";
  const notify = process.env.NOTIFY_PROVIDER ?? "mock";
  const valhallaUrl = process.env.VALHALLA_URL ?? "http://localhost:8002";
  let routing = false;
  try {
    routing = (await fetch(`${valhallaUrl}/status`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    routing = false;
  }
  const entries: StackEntry[] = [
    { label: "CockroachDB", detail: "C-SPANN vector index · ST_DWithin · SERIALIZABLE", live: true },
    { label: "Ontario 511", detail: "live road events", live: true },
    { label: "Overture Maps", detail: "logistics facilities", live: true },
    { label: "Valhalla", detail: routing ? "truck routing" : "truck routing (offline)", live: routing },
  ];
  if (embeddings === "bedrock") {
    entries.splice(1, 0, { label: "Amazon Bedrock", detail: "Titan Text Embeddings V2", live: true });
  }
  if (screen === "bedrock") {
    entries.push({ label: "Bedrock Guardrails", detail: "inbound screening", live: true });
  }
  if (notify === "ses") {
    entries.push({ label: "Amazon SES", detail: "dispatch notice", live: true });
  }
  return entries;
}

export const dynamic = "force-dynamic";

type ShipmentRow = {
  id: string;
  carrier: string | null;
  commodity: string | null;
  status: string;
  value_cad: number | null;
  sla_at: string | null;
  note: string | null;
  lon: number;
  lat: number;
  origin: string | null;
  origin_lon: number | null;
  origin_lat: number | null;
  destination: string | null;
  destination_lon: number | null;
  destination_lat: number | null;
};

type FacilityRow = {
  id: string;
  name: string | null;
  category: string;
  lon: number;
  lat: number;
  docks: string;
  active_bookings: string;
};

type BookingRow = {
  id: string;
  carrier: string;
  facility: string | null;
  dock: string;
  window_start: string;
  window_end: string;
  status: string;
};

type MemoryRow = {
  id: string;
  kind: string;
  text: string;
  created_at: string;
  facility: string | null;
  lon: number | null;
  lat: number | null;
  session_id: string;
  operator: string | null;
  promoted_by: string | null;
};

type DecisionRow = {
  id: string;
  kind: string;
  summary: string;
  evidence: Record<string, unknown> | string;
  approved_by: string | null;
  created_at: string;
  booking_id: string | null;
};

type RoadEventRow = {
  id: string;
  kind: string;
  roadway: string | null;
  direction: string | null;
  description: string | null;
  is_full_closure: boolean;
  lanes_affected: string | null;
  fetched_at: string;
  lon: number;
  lat: number;
};

type StatsRow = {
  memories: string;
  institutional_memories: string;
  bookings: string;
  decisions: string;
  facilities: string;
  road_events: string;
};

function evidenceRecord(value: DecisionRow["evidence"]) {
  if (typeof value !== "string") return value ?? {};
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function GET(request: Request) {
  const city = "toronto";
  // Read the caller's session so the Memory view shows the same two scopes the
  // agent recalls from — institutional memory PLUS what this session taught it.
  // Without it, "remember X" then opening the Memory tab is a silent no-op.
  const sessionParam = new URL(request.url).searchParams.get("sessionId");
  const sessionId = /^[0-9a-f-]{36}$/i.test(sessionParam ?? "") ? sessionParam! : null;
  const memoryScopes = sessionId ? [ORG_SESSION[city], sessionId] : [ORG_SESSION[city]];
  try {
    const [
      shipmentResult,
      risks,
      facilityResult,
      bookingResult,
      memoryResult,
      decisionResult,
      roadEventResult,
      statsResult,
      exposure,
    ] = await Promise.all([
      db.query<ShipmentRow>(
        `SELECT s.id, c.name AS carrier, s.commodity, s.status,
                s.value_cad::FLOAT8 AS value_cad, s.sla_at::TEXT AS sla_at,
                s.note, s.lon, s.lat,
                origin.name AS origin, origin.lon AS origin_lon, origin.lat AS origin_lat,
                dest.name AS destination, dest.lon AS destination_lon, dest.lat AS destination_lat
         FROM shipments s
         LEFT JOIN carriers c ON c.id = s.carrier_id
         LEFT JOIN facilities origin ON origin.id = s.origin_facility_id
         LEFT JOIN facilities dest ON dest.id = s.dest_facility_id
         WHERE s.city = $1 AND s.status <> 'delivered'
         ORDER BY s.sla_at ASC NULLS LAST, s.updated_at DESC`,
        [city],
      ),
      atRiskShipments(city),
      db.query<FacilityRow>(
        `SELECT f.id, f.name, f.category, f.lon, f.lat,
                count(DISTINCT d.id)::INT8 AS docks,
                count(DISTINCT CASE WHEN b.status = 'active' AND b.window_end > now() THEN b.id END)::INT8 AS active_bookings
         FROM facilities f
         LEFT JOIN docks d ON d.facility_id = f.id
         LEFT JOIN dock_bookings b ON b.dock_id = d.id
         WHERE f.city = $1 AND (f.category = 'demo_dc' OR f.gers_id IS NOT NULL)
         GROUP BY f.id, f.name, f.category, f.lon, f.lat
         ORDER BY (f.category = 'demo_dc') DESC, f.name ASC NULLS LAST
         LIMIT 120`,
        [city],
      ),
      db.query<BookingRow>(
        `SELECT b.id, b.carrier, f.name AS facility, d.name AS dock,
                b.window_start::TEXT AS window_start, b.window_end::TEXT AS window_end, b.status
         FROM dock_bookings b
         JOIN docks d ON d.id = b.dock_id
         JOIN facilities f ON f.id = d.facility_id
         WHERE f.city = $1 AND b.status = 'active' AND b.window_end > now()
         ORDER BY b.window_start ASC`,
        [city],
      ),
      db.query<MemoryRow>(
        `SELECT m.id, m.kind, m.text, m.created_at::TEXT AS created_at,
                m.session_id, m.operator, m.promoted_by,
                f.name AS facility,
                ST_X(m.geog::GEOMETRY) AS lon, ST_Y(m.geog::GEOMETRY) AS lat
         FROM memories m
         LEFT JOIN facilities f ON f.id = m.facility_id
         WHERE m.session_id = ANY($1::UUID[])
         ORDER BY m.created_at DESC
         LIMIT 40`,
        [memoryScopes],
      ),
      db.query<DecisionRow>(
        `SELECT id, kind, summary, evidence, approved_by,
                created_at::TEXT AS created_at, booking_id
         FROM decisions
         ORDER BY created_at DESC
         LIMIT 30`,
      ),
      db.query<RoadEventRow>(
        `SELECT id, kind, roadway, direction, description, is_full_closure,
                lanes_affected, fetched_at::TEXT AS fetched_at, lon, lat
         FROM road_events
         WHERE kind IN ('roadwork', 'accidentsAndIncidents')
           AND lon BETWEEN -80.4 AND -78.4 AND lat BETWEEN 43.1 AND 44.3
           AND (ends_at IS NULL OR ends_at > now())
         ORDER BY is_full_closure DESC, updated_at DESC NULLS LAST
         LIMIT 80`,
      ),
      db.query<StatsRow>(
        `SELECT
           (SELECT count(*) FROM memories WHERE session_id = ANY($2::UUID[]))::INT8 AS memories,
           (SELECT count(*) FROM memories WHERE session_id = $3)::INT8 AS institutional_memories,
           (SELECT count(*) FROM dock_bookings WHERE status = 'active')::INT8 AS bookings,
           (SELECT count(*) FROM decisions)::INT8 AS decisions,
           (SELECT count(*) FROM facilities WHERE city = $1)::INT8 AS facilities,
           (SELECT count(*) FROM road_events WHERE lon BETWEEN -80.4 AND -78.4 AND lat BETWEEN 43.1 AND 44.3)::INT8 AS road_events`,
        [city, memoryScopes, ORG_SESSION[city]],
      ),
      exposureGeoJSON(city),
    ]);

    const riskByShipment = new Map(risks.map((risk) => [risk.id, risk]));
    const stats = statsResult.rows[0];
    const liveFetchedAt = roadEventResult.rows[0]?.fetched_at ?? null;

    return Response.json({
      capturedAt: new Date().toISOString(),
      liveFetchedAt,
      stack: await describeStack(),
      stats: {
        memories: Number(stats.memories),
        institutionalMemories: Number(stats.institutional_memories),
        personalMemories: Number(stats.memories) - Number(stats.institutional_memories),
        bookings: Number(stats.bookings),
        decisions: Number(stats.decisions),
        facilities: Number(stats.facilities),
        roadEvents: Number(stats.road_events),
      },
      shipments: shipmentResult.rows.map((shipment) => {
        const risk = riskByShipment.get(shipment.id);
        return {
          id: shipment.id,
          carrier: shipment.carrier,
          commodity: shipment.commodity,
          status: shipment.status,
          valueCad: shipment.value_cad == null ? null : Number(shipment.value_cad),
          slaAt: shipment.sla_at,
          note: shipment.note,
          lon: shipment.lon,
          lat: shipment.lat,
          origin: shipment.origin,
          originLon: shipment.origin_lon,
          originLat: shipment.origin_lat,
          destination: shipment.destination,
          destinationLon: shipment.destination_lon,
          destinationLat: shipment.destination_lat,
          risk: risk
            ? {
                eventId: risk.event_id,
                roadway: risk.roadway,
                direction: risk.direction,
                description: risk.event_description,
                slaHours: risk.sla_hours,
              }
            : null,
        };
      }),
      facilities: facilityResult.rows.map((facility) => ({
        id: facility.id,
        name: facility.name,
        category: facility.category,
        lon: facility.lon,
        lat: facility.lat,
        docks: Number(facility.docks),
        activeBookings: Number(facility.active_bookings),
      })),
      bookings: bookingResult.rows.map((booking) => ({
        id: booking.id,
        carrier: booking.carrier,
        facility: booking.facility,
        dock: booking.dock,
        windowStart: booking.window_start,
        windowEnd: booking.window_end,
        status: booking.status,
      })),
      memories: memoryResult.rows.map((memory) => ({
        id: memory.id,
        kind: memory.kind,
        text: memory.text,
        createdAt: memory.created_at,
        facility: memory.facility,
        lon: memory.lon,
        lat: memory.lat,
        scope: memory.session_id === ORG_SESSION[city] ? ("institutional" as const) : ("personal" as const),
        operator: memory.operator,
        promotedBy: memory.promoted_by,
      })),
      decisions: decisionResult.rows.map((decision) => ({
        id: decision.id,
        kind: decision.kind,
        summary: decision.summary,
        evidence: evidenceRecord(decision.evidence),
        approvedBy: decision.approved_by,
        createdAt: decision.created_at,
        bookingId: decision.booking_id,
      })),
      roadEvents: roadEventResult.rows.map((event) => ({
        id: event.id,
        kind: event.kind,
        roadway: event.roadway,
        direction: event.direction,
        description: event.description,
        closure: event.is_full_closure,
        lanesAffected: event.lanes_affected,
        fetchedAt: event.fetched_at,
        lon: event.lon,
        lat: event.lat,
      })),
      exposure: exposure.geojson,
    });
  } catch {
    return Response.json({ error: "operations_unavailable" }, { status: 503 });
  }
}
