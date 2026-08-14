// Load real logistics facilities into `facilities` by filtering the enriched
// Overture places extract to freight/warehouse categories. Idempotent per city;
// preserves seeded demo DCs (gers_id IS NULL).
//
//   DATABASE_URL=postgresql://root@localhost:26257/lane?sslmode=disable \
//     node scripts/32_load_facilities.mjs toronto

import { createInterface } from "node:readline";
import { createReadStream } from "node:fs";
import pg from "pg";
import { cityOrThrow } from "./lib/cities.mjs";

const city = process.argv[2];
cityOrThrow(city ?? "");

const CATEGORIES = new Set([
  "freight_and_cargo_service",
  "storage_facility",
  "shipping_center",
  "warehouses",
  "distribution_services",
  "freight_forwarding_agency",
  "food_beverage_service_distribution",
  "business_storage_and_transportation",
  "railroad_freight",
  "vehicle_shipping",
]);

const url = process.env.DATABASE_URL ?? "postgresql://root@localhost:26257/lane?sslmode=disable";
const dataDir = new URL("./data/", import.meta.url).pathname;
const pool = new pg.Pool({ connectionString: url, max: 4 });

const rows = [];
const rl = createInterface({
  input: createReadStream(`${dataDir}${city}_places.enriched.ndjson`),
  crlfDelay: Infinity,
});
for await (const line of rl) {
  if (!line.trim()) continue;
  const p = JSON.parse(line);
  if (CATEGORIES.has(p.category)) rows.push(p);
}
console.log(`facilities: ${rows.length} logistics places matched`);

await pool.query("DELETE FROM facilities WHERE city = $1 AND gers_id IS NOT NULL", [city]);

const cols = ["gers_id", "city", "category", "name", "geog", "lon", "lat", "h3_8"];
const BATCH = 1000;
for (let i = 0; i < rows.length; i += BATCH) {
  const chunk = rows.slice(i, i + BATCH);
  const params = [];
  const tuples = chunk.map((row, r) => {
    const ph = cols.map((c, j) => {
      params.push(row[c]);
      const n = r * cols.length + j + 1;
      if (c === "geog") return `$${n}::GEOGRAPHY`;
      if (c === "h3_8") return `$${n}::INT8`;
      return `$${n}`;
    });
    return `(${ph.join(",")})`;
  });
  await pool.query(`INSERT INTO facilities (${cols.join(",")}) VALUES ${tuples.join(",")}`, params);
}
await pool.query("ANALYZE facilities");

const { rows: counts } = await pool.query(
  "SELECT category, count(*)::INT8 AS n FROM facilities WHERE city = $1 GROUP BY category ORDER BY n DESC",
  [city],
);
console.table(counts.map((r) => ({ category: r.category, n: Number(r.n) })));

const total = counts.reduce((s, r) => s + Number(r.n), 0);
if (total < 500) {
  console.error(`GATE FAILED: facilities = ${total} < 500`);
  process.exit(1);
}
console.log(`facilities gate passed (${total})`);
await pool.end();
