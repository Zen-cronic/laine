// Emit cell centers for a city's populated cells (input to the districts
// point-in-polygon join in DuckDB, which has no H3 functions).
import { readFileSync, writeFileSync } from "node:fs";
import { cellToLatLng } from "h3-js";
import { cityOrThrow } from "./lib/cities.mjs";

const city = process.argv[2];
cityOrThrow(city ?? "");
const dataDir = new URL("./data/", import.meta.url).pathname;

const lines = readFileSync(`${dataDir}${city}_cells.csv`, "utf8").trim().split("\n").slice(1);
const out = ["h3_8,lon,lat"];
for (const l of lines) {
  const h3_8 = l.split(",")[1];
  const [lat, lng] = cellToLatLng(BigInt(h3_8).toString(16));
  out.push(`${h3_8},${lng},${lat}`);
}
writeFileSync(`${dataDir}${city}_cell_centers.csv`, out.join("\n") + "\n");
console.log(`${out.length - 1} centers -> ${city}_cell_centers.csv`);
