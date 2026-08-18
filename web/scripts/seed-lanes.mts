// Seed the freight exercise: demo DCs with docks, carriers, in-transit
// shipments along the corridors, org-wide lane memories, and the agent
// registry. Deterministic (seeded LCG) so reloads produce identical demos.
// The operation is SIMULATED and disclosed as such in the UI. Real layers stay
// real: Overture facilities, live Ontario 511 events. Demo DCs are placed at
// facility-cluster centroids (never at a specific real business) and named
// after their locality.
// Run: DATABASE_URL=postgresql://root@localhost:26257/lane?sslmode=disable \
//        pnpm exec tsx scripts/seed-lanes.mts toronto
import { cellToLatLng } from "h3-js";
import { db } from "../src/server/db";
import { writeMemory } from "../src/server/memory";

const city = process.argv[2] ?? "toronto";

// Org-wide memory session per city: lane knowledge any session can recall.
export const ORG_SESSION: Record<string, string> = {
  toronto: "00000000-0000-4000-8000-000000000001",
};
const orgId = ORG_SESSION[city];
if (!orgId) throw new Error(`no org session for ${city}`);

// Seeded LCG — no Math.random; demos must be reproducible.
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

const kmBetween = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) => {
  const dLat = (b.lat - a.lat) * 110.574;
  const dLon = (b.lon - a.lon) * 111.32 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
};

// Demo DCs: centroids of the 3 densest, well-separated logistics clusters.
const { rows: cells } = await db.query<{ h3_8: string; n: string; locality: string | null }>(
  `SELECT f.h3_8, count(*)::INT8 AS n, max(d.locality) AS locality
   FROM facilities f LEFT JOIN districts d ON d.city = $1 AND d.h3_8 = f.h3_8
   WHERE f.city = $1 AND f.gers_id IS NOT NULL
   GROUP BY f.h3_8 ORDER BY n DESC, f.h3_8 ASC LIMIT 60`,
  [city],
);
const centers = cells.map((c) => {
  const [lat, lon] = cellToLatLng(BigInt(c.h3_8).toString(16));
  return { lon, lat, locality: c.locality, n: Number(c.n) };
});
const dcSpots: typeof centers = [];
for (const c of centers) {
  if (dcSpots.every((d) => kmBetween(c, d) >= 8) && c.locality) dcSpots.push(c);
  if (dcSpots.length === 3) break;
}
if (dcSpots.length < 3) throw new Error("could not place 3 separated demo DCs");

// Reseed in FK-safe order.
await db.query("DELETE FROM decisions WHERE booking_id IS NOT NULL");
await db.query("DELETE FROM dock_bookings");
await db.query("DELETE FROM docks");
await db.query("DELETE FROM shipments WHERE city = $1", [city]);
await db.query("DELETE FROM carriers WHERE city = $1", [city]);
await db.query("DELETE FROM facilities WHERE city = $1 AND gers_id IS NULL", [city]);
await db.query("DELETE FROM memories WHERE session_id = $1", [orgId]);

const { latLngToCell } = await import("h3-js");
const h8 = (lat: number, lon: number) => BigInt("0x" + latLngToCell(lat, lon, 8)).toString();

const dcs: { id: string; name: string; lon: number; lat: number }[] = [];
for (const spot of dcSpots) {
  const name = `DC ${spot.locality}`;
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO facilities (city, category, name, geog, lon, lat, h3_8)
     VALUES ($1, 'demo_dc', $2, $3::GEOGRAPHY, $4, $5, $6::INT8) RETURNING id`,
    [city, name, `SRID=4326;POINT(${spot.lon} ${spot.lat})`, spot.lon, spot.lat, h8(spot.lat, spot.lon)],
  );
  dcs.push({ id: rows[0].id, name, lon: spot.lon, lat: spot.lat });
  for (let d = 1; d <= 4; d++) {
    await db.query("INSERT INTO docks (facility_id, name) VALUES ($1, $2)", [rows[0].id, `Dock ${d}`]);
  }
}
console.log("demo DCs:", dcs.map((d) => d.name).join(" | "));

// Carriers: fictional names, depots offset from the first two DCs.
const carrierNames = ["Northline Carriers", "Two Rivers Freight", "Golden Horseshoe Logistics"];
const carriers: { id: string; name: string }[] = [];
for (let i = 0; i < carrierNames.length; i++) {
  const base = dcs[i % dcs.length];
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO carriers (city, name, depot_lon, depot_lat) VALUES ($1, $2, $3, $4) RETURNING id",
    [city, carrierNames[i], base.lon + 0.025, base.lat - 0.018],
  );
  carriers.push({ id: rows[0].id, name: carrierNames[i] });
}

// Shipments: 11 along DC-to-DC corridors + 3 placed approaching real, live
// full closures (simulated trucks near real events — the disclosed exercise).
const COMMODITIES = ["food products", "auto parts", "machinery", "consumer goods", "pharmaceuticals", "building materials"];
const insertShipment = async (
  lon: number, lat: number, origin: string, dest: string, carrierId: string, note: string | null,
) => {
  const commodity = COMMODITIES[Math.floor(rnd() * COMMODITIES.length)];
  const value = Math.round((20_000 + rnd() * 480_000) / 1000) * 1000;
  const slaHours = 4 + rnd() * 30;
  await db.query(
    `INSERT INTO shipments (city, carrier_id, origin_facility_id, dest_facility_id,
       geog, lon, lat, h3_8, commodity, value_cad, sla_at, note)
     VALUES ($1, $2, $3, $4, $5::GEOGRAPHY, $6, $7, $8::INT8, $9, $10,
             now() + ($11::FLOAT8 * INTERVAL '1 hour'), $12)`,
    [city, carrierId, origin, dest, `SRID=4326;POINT(${lon} ${lat})`, lon, lat,
     h8(lat, lon), commodity, value, slaHours, note],
  );
};

let shipmentCount = 0;
for (let i = 0; i < 11; i++) {
  const o = dcs[Math.floor(rnd() * dcs.length)];
  let d = dcs[Math.floor(rnd() * dcs.length)];
  if (d.id === o.id) d = dcs[(dcs.indexOf(o) + 1) % dcs.length];
  const t = 0.15 + rnd() * 0.7;
  const lon = o.lon + (d.lon - o.lon) * t + (rnd() - 0.5) * 0.01;
  const lat = o.lat + (d.lat - o.lat) * t + (rnd() - 0.5) * 0.007;
  await insertShipment(lon, lat, o.id, d.id, carriers[i % carriers.length].id, null);
  shipmentCount++;
}

// Place the exposed loads against closures that are IN FORCE AT SEED TIME, using
// the same predicate the exposure query uses (lanes.ts IN_FORCE_CLOSURE). The
// naive filter picks closures that have not started, or that only shut a ramp,
// or recurring "Nightly" projects whose ends_at spans weeks — so seeding against
// it produced a fleet that was "at risk" of nothing, and an exposure screen that
// emptied out whenever the demo ran outside the small window those events were
// genuinely active. Re-run this seed before recording and the beat is always live.
const { rows: closures } = await db.query<{ lon: number; lat: number; roadway: string; direction: string | null }>(
  `SELECT lon, lat, roadway, direction FROM road_events
   WHERE kind IN ('roadwork','accidentsAndIncidents')
     AND is_full_closure
     AND (starts_at IS NULL OR starts_at <= now())
     AND (ends_at IS NULL OR ends_at > now())
     AND description NOT ILIKE '%ramp%'
     AND (description NOT ILIKE '%nightly%'
          OR extract(hour FROM now() AT TIME ZONE 'America/Toronto') >= 21
          OR extract(hour FROM now() AT TIME ZONE 'America/Toronto') < 5)
     -- Confined to where Valhalla can actually route. Ontario 511 covers the
     -- whole province, so an unconstrained pick lands loads on HWY 400 near
     -- Bradford (44.00 N) — the exposure beat works there while the reroute
     -- returns "No path could be found". These bounds are the MEASURED routable
     -- envelope of the built tiles, probed 2026-08-16: routing succeeds to
     -- 43.95 N and across -79.90..-78.90, wider than the Overture extract bbox.
     AND lon BETWEEN -79.90 AND -78.90 AND lat BETWEEN 43.45 AND 43.95
   ORDER BY source_id ASC LIMIT 3`,
);
for (const [i, ev] of closures.entries()) {
  const o = dcs[i % dcs.length];
  const d = dcs[(i + 1) % dcs.length];
  await insertShipment(
    ev.lon + 0.008, ev.lat + 0.005, o.id, d.id, carriers[i % carriers.length].id,
    `approaching ${ev.roadway} ${ev.direction ?? ""} closure`.trim(),
  );
  shipmentCount++;
}
console.log(`${shipmentCount} shipments seeded (${closures.length} approaching closures in force right now)`);
if (closures.length === 0) {
  console.warn(
    "WARNING: no corridor closure is in force inside the routable area right now,\n" +
      "  so no load is exposed and the exposure/reroute beats will be empty.\n" +
      "  This is correct behaviour, not a bug — Ontario 511 simply has no full\n" +
      "  closure in the GTA at this hour. The reliable window is 21:00–05:00\n" +
      "  Toronto time, when the HWY 401 Express nightly closures are active.\n" +
      "  Re-run `node scripts/33_ingest_511.mjs` and re-seed then.",
  );
}

// Org-wide lane memories: DC constraints, carrier behavior, corridor and
// rest-area knowledge. Rest areas referenced are REAL (Ontario 511).
const { rows: restAreas } = await db.query<{ description: string; roadway: string | null }>(
  `SELECT description, roadway FROM road_events
   WHERE kind = 'truck_rest_area' AND description ILIKE '%Truck parking: Y%'
   ORDER BY source_id ASC LIMIT 4`,
);
const restName = (i: number) => restAreas[i % restAreas.length]?.description.split(" — ")[0] ?? "the Trenton rest area";

type Mem = { kind: string; text: string; lon: number; lat: number; facilityId?: string };
const mems: Mem[] = [];
for (const [i, dc] of dcs.entries()) {
  mems.push(
    { kind: "constraint", text: `${dc.name}: dock 4 canopy is 13'6" — no high-cube trailers; use docks 1–2 for anything over 13'.`, lon: dc.lon, lat: dc.lat, facilityId: dc.id },
    { kind: "site_note", text: `${dc.name}: receiving refuses arrivals more than 30 minutes early; the yard has no staging lane, trucks get turned around.`, lon: dc.lon, lat: dc.lat, facilityId: dc.id },
    { kind: "site_note", text: `${dc.name}: gate transponder reader has been flaky since spring — drivers should carry a paper BOL or the guard won't wave them in.`, lon: dc.lon, lat: dc.lat, facilityId: dc.id },
    { kind: "finding", text: `${carriers[i % carriers.length].name} has no-showed two night windows at ${dc.name} this quarter; book daytime windows only until their dispatcher confirms otherwise.`, lon: dc.lon, lat: dc.lat, facilityId: dc.id },
  );
}
// Corridor knowledge is pinned WHERE IT APPLIES, not at a DC midpoint.
//
// This was the single worst defect in the seed: every corridor memory was
// placed at the midpoint between two demo DCs, so a note about the
// Windsor–Detroit tunnel sat in suburban Toronto ~350 km from Windsor. Recall
// is bounded by ST_DWithin, so the geography IS the index — a memory pinned
// where it does not apply is a memory that can never be recalled correctly,
// and one pinned somewhere it does not belong is worse: it would surface for
// the wrong shipment.
//
// Consequence worth keeping: the Windsor and Kingston notes are genuinely far
// from the GTA, so they correctly do NOT surface for a Toronto-corridor
// closure. That is the mechanism working, not a gap to paper over.
const AT = {
  hwy401Core:      { lon: -79.40, lat: 43.75 },  // 401 through North York
  hwy401Pickering: { lon: -79.09, lat: 43.83 },  // 401 at Pickering
  hwy401Ajax:      { lon: -79.02, lat: 43.85 },  // 401 at Ajax
  hwy401Whitby:    { lon: -78.94, lat: 43.87 },  // 401 at Whitby
  hwy427:          { lon: -79.57, lat: 43.68 },  // 427/401 interchange
  bowmanville:     { lon: -78.70, lat: 43.91 },  // 401 WB inspection station
  kingston:        { lon: -76.50, lat: 44.23 },  // 401 east, near Kingston
  windsorTunnel:   { lon: -83.03, lat: 42.32 },  // Detroit–Windsor tunnel
  sarnia:          { lon: -82.42, lat: 43.00 },  // Blue Water Bridge
};
mems.push(
  { kind: "finding", text: `401 westbound through the core: Friday afternoon crawl adds 40–60 minutes; anything SLA-tight should roll before 14:00.`, ...AT.hwy401Core },
  { kind: "finding", text: `427 ramps have nightly closures all summer — overnight runs should plan the 407 and bill the toll to the lane, not the driver.`, ...AT.hwy427 },
  { kind: "constraint", text: `Runs east past Kingston need a planned HOS break — ${restName(0)} has overnight truck parking; the next one with space is 80 km on.`, ...AT.kingston },
  { kind: "site_note", text: `Inspection blitzes at the 401 westbound station near Bowmanville run Thursday mornings; flatbeds should budget an extra 20 minutes.`, ...AT.bowmanville },
  { kind: "constraint", text: `Windsor–Detroit at the tunnel refuses placarded loads; hazmat crosses at the Ambassador Bridge only — plan the extra 25 minutes.`, ...AT.windsorTunnel },
  { kind: "finding", text: `Friday PM border: Windsor plaza backs up badly; after 14:00 the Sarnia Blue Water crossing is usually 35 minutes faster for eastbound returns.`, ...AT.sarnia },

  // The 401 east of Toronto is the stretch the live nightly closures actually
  // sit on (Pickering–Whitby), so the org's knowledge of it lives here. Without
  // these, a reroute around a Pickering closure recalls nothing and the agent
  // correctly reports evidenceMemories: 0 — observed on camera in Take One.
  { kind: "constraint", text: `401 express lanes east of Pickering close nightly for resurfacing — the collectors stay open but drop to one lane; add 15 minutes eastbound after 21:00.`, ...AT.hwy401Pickering },
  { kind: "finding", text: `When the 401 is shut at Pickering, Highway 2 through Ajax is the only sane detour — Taunton Road backs up at the Salem Road lights and costs more than it saves.`, ...AT.hwy401Ajax },
  { kind: "site_note", text: `Whitby yards will hold a late eastbound arrival if the driver calls ahead from Pickering; unannounced late arrivals get turned away at the gate.`, ...AT.hwy401Whitby },
);

let memCount = 0;
for (const m of mems) {
  const res = await writeMemory(orgId, { kind: m.kind, text: m.text, lon: m.lon, lat: m.lat });
  if (!res.ok) throw new Error(`embed failed: ${res.reason}`);
  if (m.facilityId) {
    await db.query("UPDATE memories SET facility_id = $1 WHERE id = $2", [m.facilityId, res.id]);
  }
  memCount++;
}
console.log(`${memCount} org-wide lane memories seeded (org session ${orgId.slice(-4)})`);

// Agent registry: the fleet judges can discover.
await db.query("DELETE FROM agents");
const AGENTS: [string, string, string, string[]][] = [
  ["dispatcher", "1.2.0", "dispatcher", ["recall", "remember", "propose_reroute", "score_exposure"]],
  ["carrier-a", "1.0.3", "carrier", ["book_dock_slot"]],
  ["carrier-b", "1.0.3", "carrier", ["book_dock_slot"]],
  ["inbound-screener", "0.9.1", "screener", ["screen_inbound"]],
];
for (const [name, version, kind, scopes] of AGENTS) {
  await db.query(
    "INSERT INTO agents (name, version, kind, scopes) VALUES ($1, $2, $3, $4)",
    [name, version, kind, scopes],
  );
}
console.log(`${AGENTS.length} agents registered`);
await db.end();
