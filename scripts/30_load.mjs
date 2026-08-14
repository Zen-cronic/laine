// Load enriched extracts into CockroachDB. Idempotent per city (DELETE then batched
// INSERT — works identically against local Docker and CockroachDB Cloud, unlike
// nodelocal IMPORT). Applies db/migrations/*.sql first.
//
//   DATABASE_URL=postgresql://root@localhost:26257/regen?sslmode=disable \
//     node scripts/30_load.mjs <city>

import { readFileSync, readdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { createReadStream } from "node:fs";
import pg from "pg";
import { cityOrThrow } from "./lib/cities.mjs";

const city = process.argv[2];
cityOrThrow(city ?? "");

const url = process.env.DATABASE_URL ?? "postgresql://root@localhost:26257/regen?sslmode=disable";
const dataDir = new URL("./data/", import.meta.url).pathname;
const migDir = new URL("../db/migrations/", import.meta.url).pathname;

// The target database may not exist yet — bootstrap via defaultdb.
{
  const parsed = new URL(url);
  const dbName = parsed.pathname.slice(1) || "regen";
  parsed.pathname = "/defaultdb"; // replace ONLY the path (the db name may prefix the username)
  const bootstrap = new pg.Client({ connectionString: parsed.toString() });
  await bootstrap.connect();
  await bootstrap.query(`CREATE DATABASE IF NOT EXISTS ${dbName}`);
  await bootstrap.end();
}

const pool = new pg.Pool({ connectionString: url, max: 4 });

// Migrations (idempotent DDL; 0001's cluster setting may be managed on Cloud — non-fatal)
for (const f of readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort()) {
  const sql = readFileSync(migDir + f, "utf8");
  try {
    await pool.query(sql);
    console.log(`migration ${f}: ok`);
  } catch (e) {
    if (f.startsWith("0001")) console.warn(`migration ${f}: skipped (${e.message})`);
    else throw e;
  }
}

async function batchInsert(table, cols, rows, { casts = {} } = {}) {
  if (rows.length === 0) return;
  const BATCH = 1000;
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const params = [];
    const tuples = chunk.map((row, r) => {
      const ph = cols.map((c, j) => {
        params.push(row[c]);
        const n = r * cols.length + j + 1;
        return casts[c] ? `$${n}::${casts[c]}` : `$${n}`;
      });
      return `(${ph.join(",")})`;
    });
    await pool.query(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${tuples.join(",")}`, params);
  }
  console.log(`${table}: inserted ${rows.length}`);
}

// places
{
  await pool.query("DELETE FROM places WHERE city = $1", [city]);
  const rows = [];
  const rl = createInterface({
    input: createReadStream(`${dataDir}${city}_places.enriched.ndjson`),
    crlfDelay: Infinity,
  });
  for await (const line of rl) if (line.trim()) rows.push(JSON.parse(line));
  await batchInsert(
    "places",
    ["gers_id", "city", "category", "name", "lon", "lat", "geog", "h3_8", "h3_9", "confidence"],
    rows,
    { casts: { geog: "GEOGRAPHY", h3_8: "INT8", h3_9: "INT8" } },
  );
}

// population + cell_stats. capacity_m2/addr_count come from the optional DuckDB
// rollups (12_extract_buildings.sh); a cell missing from a rollup keeps NULL =
// unmeasured (absent ≠ zero, everywhere).
{
  const { existsSync } = await import("node:fs");
  const optionalAxis = (name) => {
    const path = `${dataDir}${city}_${name}.csv`;
    const m = new Map();
    if (existsSync(path)) {
      for (const l of readFileSync(path, "utf8").trim().split("\n").slice(1)) {
        const [h3_8, v] = l.split(",");
        m.set(h3_8, Number(v));
      }
    }
    return m;
  };
  const capacity = optionalAxis("capacity");
  const addresses = optionalAxis("addresses");
  console.log(`axes: capacity ${capacity.size} cells, addresses ${addresses.size} cells`);

  const lines = readFileSync(`${dataDir}${city}_cells.csv`, "utf8").trim().split("\n").slice(1);
  const rows = lines.map((l) => {
    const [c, h3_8, population] = l.split(",");
    return { city: c, h3_8, population: Number(population) };
  });
  await pool.query("DELETE FROM population WHERE city = $1", [city]);
  await batchInsert("population", ["city", "h3_8", "population"], rows, { casts: { h3_8: "INT8" } });
  await pool.query("DELETE FROM cell_stats WHERE city = $1", [city]);
  await batchInsert(
    "cell_stats",
    ["city", "h3_8", "population", "capacity_m2", "addr_count"],
    rows.map((r) => ({
      ...r,
      capacity_m2: capacity.get(r.h3_8) ?? null,
      addr_count: addresses.get(r.h3_8) ?? null,
    })),
    { casts: { h3_8: "INT8" } },
  );
}

// cell_neighbors (global keyspace — UPSERT to stay idempotent across cities sharing edges)
{
  const lines = readFileSync(`${dataDir}${city}_neighbors.csv`, "utf8").trim().split("\n").slice(1);
  const seen = new Set();
  const rows = [];
  for (const l of lines) {
    if (!seen.has(l)) {
      seen.add(l);
      const [h3_8, nbr_h3_8] = l.split(",");
      rows.push({ h3_8, nbr_h3_8 });
    }
  }
  const BATCH = 2000;
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const params = [];
    const tuples = chunk.map((row, r) => {
      params.push(row.h3_8, row.nbr_h3_8);
      return `($${r * 2 + 1}::INT8,$${r * 2 + 2}::INT8)`;
    });
    await pool.query(`UPSERT INTO cell_neighbors (h3_8, nbr_h3_8) VALUES ${tuples.join(",")}`, params);
  }
  console.log(`cell_neighbors: upserted ${rows.length}`);
}

// districts (optional artifact — produced by 23_build_districts.sh)
{
  const path = `${dataDir}${city}_districts.csv`;
  const { existsSync } = await import("node:fs");
  if (existsSync(path)) {
    const lines = readFileSync(path, "utf8").trim().split("\n").slice(1);
    const rows = lines.map((l) => {
      const [c, h3_8, ...rest] = l.split(",");
      // locality may contain commas and be quoted by DuckDB's CSV writer
      const locality = rest.join(",").replace(/^"|"$/g, "").replace(/""/g, '"');
      return { city: c, h3_8, locality };
    });
    await pool.query("DELETE FROM districts WHERE city = $1", [city]);
    await batchInsert("districts", ["city", "h3_8", "locality"], rows, {
      casts: { h3_8: "INT8" },
    });
  } else {
    console.log("districts: no artifact, skipped");
  }
}

await pool.query("ANALYZE places");
await pool.query("ANALYZE cell_stats");
await pool.query("ANALYZE cell_neighbors");

// Verification gates — fail loudly on regressions.
const counts = {};
for (const t of ["places", "population", "cell_stats"]) {
  const { rows } = await pool.query(`SELECT count(*)::INT8 AS n FROM ${t} WHERE city = $1`, [city]);
  counts[t] = Number(rows[0].n);
}
const { rows: nbrRows } = await pool.query("SELECT count(*)::INT8 AS n FROM cell_neighbors");
counts.cell_neighbors = Number(nbrRows[0].n);
console.log("counts:", counts);

const gates =
  city === "berlin"
    ? { places: 50_000, cell_stats: 2_000 }
    : { places: 10_000, cell_stats: 500 };
for (const [t, min] of Object.entries(gates)) {
  if (counts[t] < min) {
    console.error(`GATE FAILED: ${t} = ${counts[t]} < ${min}`);
    process.exit(1);
  }
}
console.log("all gates passed");
await pool.end();
