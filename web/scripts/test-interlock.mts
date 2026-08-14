// Interlock race proof against live CRDB. Two dedicated PoolClients = two real
// sessions; a promise barrier holds both transactions past the conflict probe,
// so both would insert — write skew — and SERIALIZABLE must refuse one.
// Run: pnpm exec tsx scripts/test-interlock.mts
import { db } from "../src/server/db";
import { grantClearance, type GrantEvent } from "../src/server/interlock";

// Synthetic assets (the race doesn't need real infrastructure rows).
const { rows: assets } = await db.query<{ id: string }>(
  `INSERT INTO assets (city, class, name, geom_type, geog, lon, lat, h3_8)
   SELECT 'testville', 'substation', 'TEST-SUB-' || i, 'Point',
          ST_SetSRID(ST_MakePoint((13.0 + i * 0.001)::FLOAT8, 52.0::FLOAT8), 4326)::GEOGRAPHY,
          (13.0 + i * 0.001)::FLOAT8, 52.0::FLOAT8, (614000000000000000 + i)::INT8
   FROM generate_series(1, 3) AS g(i)
   RETURNING id`,
);
const points = assets.map((a) => a.id);
console.log(`seeded ${points.length} synthetic isolation points`);

// Decisions require session provenance (NOT NULL by design).
const { rows: sess } = await db.query<{ id: string }>(
  "INSERT INTO sessions (city) VALUES ('testville') RETURNING id",
);
const sessionId = sess[0].id;

const log: GrantEvent[] = [];
const window = {
  startsAt: new Date(),
  endsAt: new Date(Date.now() + 4 * 3600_000),
};

// Barrier: both grants must pass their probe before either inserts.
let releaseBarrier!: () => void;
const barrier = new Promise<void>((r) => (releaseBarrier = r));
let probesPassed = 0;
const afterProbe = () => {
  probesPassed++;
  if (probesPassed === 2) releaseBarrier();
  return barrier;
};

const [alpha, bravo] = await Promise.all([db.connect(), db.connect()]);
const race = await Promise.all([
  grantClearance(
    {
      city: "testville", crew: "Crew Alpha",
      assetIds: points, ...window, sessionId,
      decision: { summary: "test grant A", evidence: { test: true } },
    },
    { client: alpha, afterProbe, onEvent: (e) => log.push(e) },
  ),
  grantClearance(
    {
      city: "testville", crew: "Crew Bravo",
      assetIds: [points[1], points[2]], ...window, sessionId, // overlapping subset
      decision: { summary: "test grant B", evidence: { test: true } },
    },
    { client: bravo, afterProbe, onEvent: (e) => log.push(e) },
  ),
]);
alpha.release();
bravo.release();

console.log("\nrace timeline:");
for (const e of log) console.log(`  [${e.crew}] ${e.step}${e.detail ? " — " + e.detail : ""}`);

const winners = race.filter((r) => r.granted).length;
const sawRetry = log.some((e) => e.step === "retry-40001");
const refusal = race.find((r) => !r.granted);
console.log(`\nexactly one committed: ${winners === 1 ? "PASS" : `FAIL (${winners})`}`);
console.log(`loser hit real 40001:  ${sawRetry ? "PASS" : "FAIL"}`);
console.log(
  `refusal names winner:  ${refusal && !refusal.granted && refusal.conflictingCrew ? `PASS (${refusal.conflictingCrew})` : "FAIL"}`,
);

// Atomicity: no clearance without decision, no decision without clearance.
const { rows: orphans } = await db.query(
  `SELECT (SELECT count(*) FROM clearances cl WHERE cl.city = 'testville'
             AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.clearance_id = cl.id))::INT8 AS clearance_no_decision,
          (SELECT count(*) FROM decisions d
             JOIN clearances cl ON cl.id = d.clearance_id
             WHERE cl.city = 'testville' AND d.kind = 'clearance'
               AND NOT EXISTS (SELECT 1 FROM clearance_points cp WHERE cp.clearance_id = cl.id))::INT8 AS decision_no_points`,
);
console.log(
  `atomic seal (0 orphans): ${Number(orphans[0].clearance_no_decision) === 0 && Number(orphans[0].decision_no_points) === 0 ? "PASS" : "FAIL"} ${JSON.stringify(orphans[0])}`,
);

// Second wave: a sequential request over a point the WINNER holds must get the
// clean (probe-path) refusal — no race needed.
const followUp = await grantClearance({
  city: "testville", crew: "Crew Charlie",
  assetIds: [points[1]], ...window, sessionId,
  decision: { summary: "test grant C", evidence: { test: true } },
});
console.log(
  `sequential clean refusal: ${!followUp.granted && followUp.conflictingCrew ? `PASS (held by ${followUp.conflictingCrew})` : "FAIL"}`,
);

// cleanup
await db.query(`DELETE FROM decisions WHERE clearance_id IN (SELECT id FROM clearances WHERE city='testville')`);
await db.query(`DELETE FROM clearance_points WHERE clearance_id IN (SELECT id FROM clearances WHERE city='testville')`);
await db.query(`DELETE FROM clearances WHERE city='testville'`);
await db.query(`DELETE FROM assets WHERE city='testville'`);
await db.end();
