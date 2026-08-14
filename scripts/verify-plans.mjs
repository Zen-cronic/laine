// EXPLAIN regression guard for the three hot queries: fails loudly if a schema
// change knocks a query off its intended index.
//   node scripts/verify-plans.mjs
import pg from "pg";

const url = process.env.DATABASE_URL ?? "postgresql://root@localhost:26257/regen?sslmode=disable";
const pool = new pg.Pool({ connectionString: url, max: 2 });

const vec = `'[${Array(768).fill(0.01).join(",")}]'::VECTOR(768)`;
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
    name: "spatial proximity uses the inverted (GIST) index",
    expect: "inverted filter",
    sql: `EXPLAIN SELECT count(*) FROM places
          WHERE ST_DWithin(geog, ST_SetSRID(ST_MakePoint(13.40, 52.50), 4326)::GEOGRAPHY, 800.0)`,
  },
  {
    name: "supply join uses the (city, category, h3_8) btree",
    expect: "places_city_cat_h8",
    sql: `EXPLAIN SELECT n.h3_8, count(*) FROM cell_neighbors n
          JOIN places p ON p.h3_8 = n.nbr_h3_8
          WHERE p.city = 'berlin' AND p.category = 'bakery'
          GROUP BY n.h3_8`,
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
