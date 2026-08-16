// Slot Race proof against live CRDB. Two dedicated connections AS TWO SQL
// IDENTITIES (carrier_a, carrier_b — zero-trust: each carrier agent holds its
// own credentials); a promise barrier holds both transactions past the overlap
// probe, so both would insert — write skew — and SERIALIZABLE must refuse one.
// Run: pnpm exec tsx scripts/test-slot-race.mts
import pg from "pg";
import { db } from "../src/server/db";
import { bookDock, type BookingEvent } from "../src/server/interlock";

// Synthetic facility + dock (the race doesn't need the seeded demo data).
const { rows: fac } = await db.query<{ id: string }>(
  `INSERT INTO facilities (city, category, name, geog, lon, lat, h3_8)
   VALUES ('testville', 'demo_dc', 'TEST-DC', 'SRID=4326;POINT(-79.5 43.7)'::GEOGRAPHY,
           -79.5, 43.7, 613242259539558399)
   RETURNING id`,
);
const { rows: dock } = await db.query<{ id: string }>(
  "INSERT INTO docks (facility_id, name) VALUES ($1, 'Dock T') RETURNING id",
  [fac[0].id],
);
const dockId = dock[0].id;
console.log("seeded synthetic dock", dockId.slice(0, 8));

// Decisions require session provenance (NOT NULL by design).
const { rows: sess } = await db.query<{ id: string }>(
  "INSERT INTO sessions (city) VALUES ('testville') RETURNING id",
);
const sessionId = sess[0].id;

// Two SQL identities: each racing carrier agent is its own database principal.
// Locally (insecure mode) passwordless; on Cloud pass CARRIER_A_PASSWORD /
// CARRIER_B_PASSWORD and the users are created with those credentials.
for (const user of ["carrier_a", "carrier_b"] as const) {
  const pw = process.env[`${user.toUpperCase()}_PASSWORD`];
  if (pw) {
    await db.query(`CREATE USER IF NOT EXISTS ${user} WITH PASSWORD '${pw.replace(/'/g, "''")}'`);
  } else {
    await db.query(`CREATE USER IF NOT EXISTS ${user}`);
  }
}
// Least privilege, and nothing more: probe + insert bookings (SELECT also
// covers RETURNING and the FK check), append-only decisions, FK read on docks.
await db.query("GRANT SELECT, INSERT ON TABLE dock_bookings TO carrier_a, carrier_b");
await db.query("GRANT INSERT ON TABLE decisions TO carrier_a, carrier_b");
await db.query("GRANT SELECT ON TABLE docks TO carrier_a, carrier_b");

const baseUrl = process.env.DATABASE_URL ?? "postgresql://root@localhost:26257/lane?sslmode=disable";
const asUser = (user: string) => {
  const u = new URL(baseUrl);
  u.username = user;
  if (process.env[`${user.toUpperCase()}_PASSWORD`]) {
    u.password = process.env[`${user.toUpperCase()}_PASSWORD`]!; // Cloud: real credentials
  }
  return new pg.Pool({ connectionString: u.toString(), max: 1 });
};
const poolA = asUser("carrier_a");
const poolB = asUser("carrier_b");
const [alpha, bravo] = await Promise.all([poolA.connect(), poolB.connect()]);
for (const [name, client] of [["alpha", alpha], ["bravo", bravo]] as const) {
  const { rows } = await client.query<{ user: string }>("SELECT current_user AS user");
  console.log(`${name} connected as SQL identity: ${rows[0].user}`);
}

const log: BookingEvent[] = [];
const now = Date.now();
const windowA = { windowStart: new Date(now + 3600_000), windowEnd: new Date(now + 5 * 3600_000) };
const windowB = { windowStart: new Date(now + 3 * 3600_000), windowEnd: new Date(now + 7 * 3600_000) }; // overlaps A

// Barrier: both bookings must pass their probe before either inserts.
let releaseBarrier!: () => void;
const barrier = new Promise<void>((r) => (releaseBarrier = r));
let probesPassed = 0;
const afterProbe = () => {
  probesPassed++;
  if (probesPassed === 2) releaseBarrier();
  return barrier;
};

const race = await Promise.all([
  bookDock(
    {
      dockId, carrier: "Northline Carriers", ...windowA, sessionId,
      decision: { summary: "test booking A", evidence: { test: true } },
    },
    { client: alpha, afterProbe, onEvent: (e) => log.push(e) },
  ),
  bookDock(
    {
      dockId, carrier: "Two Rivers Freight", ...windowB, sessionId,
      decision: { summary: "test booking B", evidence: { test: true } },
    },
    { client: bravo, afterProbe, onEvent: (e) => log.push(e) },
  ),
]);
alpha.release();
bravo.release();
await poolA.end();
await poolB.end();

console.log("\nrace timeline:");
for (const e of log) console.log(`  [${e.carrier}] ${e.step}${e.detail ? " — " + e.detail : ""}`);

const winners = race.filter((r) => r.booked).length;
const sawRetry = log.some((e) => e.step === "retry-40001");
const refusal = race.find((r) => !r.booked);
// A script that prints FAIL and exits 0 is not a proof. Every assertion below
// routes through this counter, and the process exit code reflects it.
let failed = 0;
const assert = (label: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? " — " + detail : ""}`);
  if (!ok) failed++;
};

assert("exactly one committed", winners === 1, `winners=${winners}`);
assert("loser hit real 40001", sawRetry);
assert(
  "refusal names winner",
  Boolean(refusal && !refusal.booked && refusal.conflictingCarrier),
  refusal && !refusal.booked ? String(refusal.conflictingCarrier) : "",
);

// Atomicity: no booking without its sealed decision (and counts must match).
const { rows: seal } = await db.query(
  `SELECT (SELECT count(*) FROM dock_bookings b WHERE b.dock_id = $1
             AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.booking_id = b.id))::INT8 AS booking_no_decision,
          (SELECT count(*) FROM dock_bookings b WHERE b.dock_id = $1)::INT8 AS bookings,
          (SELECT count(*) FROM decisions d JOIN dock_bookings b ON b.id = d.booking_id
             WHERE b.dock_id = $1)::INT8 AS decisions`,
  [dockId],
);
const s = seal[0] as { booking_no_decision: string; bookings: string; decisions: string };
assert(
  "atomic seal (0 orphans)",
  Number(s.booking_no_decision) === 0 && s.bookings === s.decisions,
  JSON.stringify(s),
);

// Second wave: a sequential request overlapping the WINNER's committed window
// must get the clean (probe-path) refusal — no race needed.
const followUp = await bookDock({
  dockId, carrier: "Golden Horseshoe Logistics",
  windowStart: new Date(now + 2 * 3600_000), windowEnd: new Date(now + 4 * 3600_000),
  sessionId,
  decision: { summary: "test booking C", evidence: { test: true } },
});
assert(
  "sequential clean refusal",
  Boolean(!followUp.booked && followUp.conflictingCarrier),
  !followUp.booked ? `held by ${followUp.conflictingCarrier}` : "",
);

// cleanup — by city, so leftovers from any earlier aborted run go too
await db.query(`DELETE FROM decisions WHERE booking_id IN (
  SELECT b.id FROM dock_bookings b JOIN docks d ON d.id = b.dock_id
  JOIN facilities f ON f.id = d.facility_id WHERE f.city = 'testville')`);
await db.query(`DELETE FROM dock_bookings WHERE dock_id IN (
  SELECT d.id FROM docks d JOIN facilities f ON f.id = d.facility_id WHERE f.city = 'testville')`);
await db.query(`DELETE FROM docks WHERE facility_id IN (SELECT id FROM facilities WHERE city = 'testville')`);
await db.query("DELETE FROM facilities WHERE city = 'testville'");
await db.query("DELETE FROM sessions WHERE city = 'testville'");
await db.end();

console.log(failed === 0 ? "\nall interlock checks passed" : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
