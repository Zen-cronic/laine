// EXPLAIN regression guard for the hot queries: fails loudly if a schema
// change knocks a query off its intended index.
//   node scripts/verify-plans.mjs
import pg from "pg";

const url = process.env.DATABASE_URL ?? "postgresql://root@localhost:26257/lane?sslmode=disable";
const pool = new pg.Pool({ connectionString: url, max: 2 });

const dim = Number(process.env.EMBEDDING_DIM ?? 768);
const vec = `'[${Array(dim).fill(0.01).join(",")}]'::VECTOR(${dim})`;
const CHECKS = [
  {
    name: "memory recall uses the C-SPANN vector index",
    expect: "vector search",
    sql: `EXPLAIN SELECT id FROM (
            SELECT id, geog, embedding <=> ${vec} AS dist
            FROM memories@memories_vec
            WHERE session_id = '00000000-0000-0000-0000-000000000001'
            ORDER BY embedding <=> ${vec} LIMIT 24
          ) sub ORDER BY dist LIMIT 6`,
  },
  {
    name: "exposure proximity uses the road_events inverted (GIST) index",
    expect: "inverted filter",
    sql: `EXPLAIN SELECT count(*) FROM road_events
          WHERE ST_DWithin(geog, ST_SetSRID(ST_MakePoint(-79.5, 43.7), 4326)::GEOGRAPHY, 5000.0)`,
  },
  {
    name: "booking conflict probe scans the (dock_id, window_start) index",
    expect: "dock_bookings_probe",
    sql: `EXPLAIN SELECT DISTINCT carrier FROM dock_bookings@dock_bookings_probe
          WHERE dock_id = '00000000-0000-0000-0000-000000000000'
            AND status = 'active'
            AND window_start < now() + INTERVAL '4 hours' AND window_end > now()`,
  },
  {
    name: "shipment status queries use the (city, status, h3_8) btree",
    expect: "shipments_city_status_h8",
    sql: `EXPLAIN SELECT count(*) FROM shipments
          WHERE city = 'toronto' AND status = 'in_transit'`,
  },
];

let failed = 0;
for (const c of CHECKS) {
  const { rows } = await pool.query(c.sql);
  const plan = rows.map((r) => Object.values(r)[0]).join("\n");
  const ok = plan.includes(c.expect);
  console.log(`${ok ? "PASS" : "FAIL"}  ${c.name}`);
  if (!ok) {
    failed++;
    console.log(plan.split("\n").slice(0, 12).join("\n"));
  }
}
await pool.end();
process.exit(failed === 0 ? 0 : 1);
