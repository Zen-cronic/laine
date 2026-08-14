// Enrich raw extracts with H3 ids (as INT8 decimal strings) and EWKT geography.
//
//   node scripts/20_enrich.mjs places <city>       # data/<city>_places.ndjson -> data/<city>_places.enriched.ndjson
//   node scripts/20_enrich.mjs population <city>   # data/<CC>_population.csv  -> data/<city>_cells.csv + data/<city>_neighbors.csv
//
// H3 ids: h3-js returns hex strings; CRDB stores INT8. BigInt('0x'+hex).toString()
// is lossless both ways (verified in scripts/00_spike.sql probe 4).

import { createReadStream, createWriteStream, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { latLngToCell, cellToLatLng, gridDisk } from "h3-js";
import { cityOrThrow, inBbox } from "./lib/cities.mjs";

const [mode, city] = process.argv.slice(2);
const spec = cityOrThrow(city ?? "");
const dataDir = new URL("./data/", import.meta.url).pathname;

const hexToInt8 = (hex) => BigInt("0x" + hex).toString();

if (mode === "places") {
  const src = `${dataDir}${city}_places.ndjson`;
  const dst = `${dataDir}${city}_places.enriched.ndjson`;
  const out = createWriteStream(dst);
  let rows = 0, skipped = 0;
  const rl = createInterface({ input: createReadStream(src), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const p = JSON.parse(line);
    if (!p.category || !Number.isFinite(p.lon) || !Number.isFinite(p.lat)) { skipped++; continue; }
    const rec = {
      gers_id: p.id,
      city,
      category: p.category,
      name: p.name ?? null,
      lon: p.lon,
      lat: p.lat,
      geog: `SRID=4326;POINT(${p.lon} ${p.lat})`,
      h3_8: hexToInt8(latLngToCell(p.lat, p.lon, 8)),
      h3_9: hexToInt8(latLngToCell(p.lat, p.lon, 9)),
      confidence: p.confidence ?? null,
    };
    out.write(JSON.stringify(rec) + "\n");
    rows++;
  }
  out.end();
  console.log(`places: ${rows} enriched, ${skipped} skipped (no category/coords) -> ${dst}`);
} else if (mode === "population") {
  // Kontur CSV: h3_hex,population — clip to the city bbox by cell center.
  const src = `${dataDir}${spec.country}_population.csv`;
  const cellsDst = `${dataDir}${city}_cells.csv`;
  const nbrsDst = `${dataDir}${city}_neighbors.csv`;
  const cells = createWriteStream(cellsDst);
  const nbrs = createWriteStream(nbrsDst);
  cells.write("city,h3_8,population\n");
  nbrs.write("h3_8,nbr_h3_8\n");
  let rows = 0, pairs = 0;
  for (const line of readFileSync(src, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const comma = line.indexOf(",");
    const hex = line.slice(0, comma);
    const pop = Number(line.slice(comma + 1));
    if (!hex || !Number.isFinite(pop)) continue;
    const [lat, lng] = cellToLatLng(hex);
    if (!inBbox(spec.bbox, lng, lat)) continue;
    const id = hexToInt8(hex);
    cells.write(`${city},${id},${pop}\n`);
    // k-ring(1) includes the center cell, so supply counts the cell plus its 6
    // neighbours (~1.4 km reach) — a rival across the street still competes.
    for (const n of gridDisk(hex, 1)) {
      nbrs.write(`${id},${hexToInt8(n)}\n`);
      pairs++;
    }
    rows++;
  }
  cells.end();
  nbrs.end();
  console.log(`population: ${rows} cells in ${city} bbox -> ${cellsDst}; ${pairs} neighbor pairs -> ${nbrsDst}`);
} else {
  console.error("usage: 20_enrich.mjs <places|population> <city>");
  process.exit(1);
}
