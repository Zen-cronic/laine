// Monthly OSM element counts per category from the ohsome API (HeiGIT) →
// poi_history. One request per (city, category) covering the whole window.
//   node scripts/13_load_history.mjs <city>
import pg from "pg";
import { cityOrThrow } from "./lib/cities.mjs";

const city = process.argv[2];
const spec = cityOrThrow(city ?? "");

// Our Overture category id → ohsome OSM filter.
const FILTERS = {
  bakery: "shop=bakery",
  cafe: "amenity=cafe",
  coffee_shop: "amenity=cafe",
  restaurant: "amenity=restaurant",
  bar: "amenity=bar",
  pharmacy: "amenity=pharmacy",
  gym: "leisure=fitness_centre",
  book_store: "shop=books",
  florist: "shop=florist",
  barber_shop: "shop=hairdresser",
  supermarket: "shop=supermarket",
};

const url = process.env.DATABASE_URL ?? "postgresql://root@localhost:26257/regen?sslmode=disable";
const pool = new pg.Pool({ connectionString: url, max: 2 });
const { bbox } = spec;
const bboxes = `${bbox.xmin},${bbox.ymin},${bbox.xmax},${bbox.ymax}`;
const time = "2022-01-01/2026-07-01/P1M";

for (const [category, filter] of Object.entries(FILTERS)) {
  const body = new URLSearchParams({
    bboxes,
    time,
    filter: `${filter} and (type:node or type:way)`,
  });
  const res = await fetch("https://api.ohsome.org/v1/elements/count", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    console.error(`${category}: ohsome ${res.status} — skipped`);
    continue;
  }
  const { result } = await res.json();
  const params = [];
  const tuples = result.map((r, i) => {
    params.push(city, category, r.timestamp.slice(0, 10), Math.round(r.value));
    const n = i * 4;
    return `($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4})`;
  });
  await pool.query(
    `UPSERT INTO poi_history (city, category, month, count) VALUES ${tuples.join(",")}`,
    params,
  );
  const first = result[0], last = result.at(-1);
  console.log(
    `${category}: ${result.length} months, ${Math.round(first.value)} -> ${Math.round(last.value)}`,
  );
}
await pool.end();
