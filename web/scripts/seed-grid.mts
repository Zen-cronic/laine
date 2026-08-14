// Seed the storm scenario: crews, outage reports around real feeders, and
// org-wide site-history memories anchored to real substations.
// Deterministic (seeded LCG) so reloads produce identical demos.
// The storm is SIMULATED and disclosed as such in the UI; the assets are real.
// Run: pnpm exec tsx scripts/seed-grid.mts <city>
import { db } from "../src/server/db";
import { writeMemory } from "../src/server/memory";

const city = process.argv[2] ?? "toronto";

// Org-wide memory session per city: site history any session can recall.
export const ORG_SESSION: Record<string, string> = {
  toronto: "00000000-0000-4000-8000-000000000001",
  portland: "00000000-0000-4000-8000-000000000002",
};
const orgId = ORG_SESSION[city];
if (!orgId) throw new Error(`no org session for ${city}`);

// Seeded LCG — no Math.random; demos must be reproducible.
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

// Pick the 3 "storm feeders": largest named substations, deterministic order.
const { rows: feeders } = await db.query<{ id: string; name: string | null; lon: number; lat: number }>(
  `SELECT id, name, lon, lat FROM assets
   WHERE city = $1 AND class = 'substation' AND name IS NOT NULL
   ORDER BY st_area(geog) DESC, id ASC LIMIT 3`,
  [city],
);
if (feeders.length < 3) throw new Error("need 3 named substations");
console.log("storm feeders:", feeders.map((f) => f.name).join(" | "));

// Crews: two depots offset from the first two feeders.
await db.query("DELETE FROM crews WHERE city = $1", [city]);
const crewNames = ["Crew 7 (North)", "Crew 12 (South)"];
for (let i = 0; i < 2; i++) {
  await db.query(
    "INSERT INTO crews (city, name, depot_lon, depot_lat) VALUES ($1, $2, $3, $4)",
    [city, crewNames[i], feeders[i].lon + 0.02, feeders[i].lat - 0.015],
  );
}

// Outages: 5-7 reports jittered around each storm feeder.
await db.query("DELETE FROM outages WHERE city = $1", [city]);
const NOTES = [
  "whole block dark, traffic signals out",
  "loud bang from transformer, smoke reported",
  "line down across roadway, police on scene",
  "partial outage, flickering for 20 min first",
  "tree on line after wind gust",
  "customer on home oxygen called twice",
  "apartment tower lost elevators",
];
let outageCount = 0;
for (const f of feeders) {
  const n = 5 + Math.floor(rnd() * 3);
  for (let i = 0; i < n; i++) {
    const lon = f.lon + (rnd() - 0.5) * 0.02;
    const lat = f.lat + (rnd() - 0.5) * 0.014;
    const { latLngToCell } = await import("h3-js");
    await db.query(
      `INSERT INTO outages (city, asset_id, geog, lon, lat, h3_8, note)
       VALUES ($1, $2, $3::GEOGRAPHY, $4, $5, $6::INT8, $7)`,
      [
        city, f.id, `SRID=4326;POINT(${lon} ${lat})`, lon, lat,
        BigInt("0x" + latLngToCell(lat, lon, 8)).toString(),
        NOTES[Math.floor(rnd() * NOTES.length)],
      ],
    );
    outageCount++;
  }
}
console.log(`${outageCount} outage reports seeded across 3 feeders`);

// Org-wide site-history memories: what the org already knows about these places.
// Anchored to real substations near each feeder (and a few elsewhere).
const { rows: sites } = await db.query<{ id: string; name: string | null; lon: number; lat: number }>(
  `SELECT id, name, lon, lat FROM assets
   WHERE city = $1 AND class = 'substation' AND name IS NOT NULL
   ORDER BY st_area(geog) DESC, id ASC LIMIT 12`,
  [city],
);
const HISTORY = (s: { name: string | null }) => [
  { kind: "site_note", text: `${s.name}: feeder tripped during the 2023 ice storm; recloser needs a manual reset after any sustained fault — remote reset has failed twice here.` },
  { kind: "constraint", text: `${s.name}: access gate is on the rear laneway; key box code is held by the control room, not the crew. Budget 15 extra minutes.` },
  { kind: "site_note", text: `${s.name}: bay 2 rebuilt in 2024 by contractor after corrosion findings; torque check on bus connections due this year.` },
  { kind: "finding", text: `${s.name}: vegetation contact was the root cause of the last three faults on the east span; trimming backlog reported.` },
  { kind: "constraint", text: `${s.name}: adjacent hospital feed — any planned isolation here requires 48h notice to the facility manager.` },
];
await db.query("DELETE FROM memories WHERE session_id = $1", [orgId]);
let memCount = 0;
for (const [i, s] of sites.entries()) {
  const notes = HISTORY(s);
  const take = i < 3 ? 3 : 1; // storm feeders get richer history
  for (let j = 0; j < take; j++) {
    const note = notes[(i + j) % notes.length];
    const res = await writeMemory(orgId, { ...note, lon: s.lon, lat: s.lat });
    if (!res.ok) throw new Error(`embed failed: ${res.reason}`);
    await db.query("UPDATE memories SET asset_id = $1 WHERE id = $2", [s.id, res.id]);
    memCount++;
  }
}
console.log(`${memCount} org-wide site memories seeded (org session ${orgId.slice(-4)})`);
await db.end();
