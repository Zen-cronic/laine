# Data sources

All public, no auth. Every release is pinned so counts stay reproducible across
reloads and across machines.

> The Overture release rotates. Enumerate current releases before changing the pin:
> `curl -s "https://overturemaps-us-west-2.s3.amazonaws.com/?list-type=2&delimiter=/&prefix=release/" | grep -o '<Prefix>release/[^<]*</Prefix>' | sed 's/<[^>]*>//g'`

## Places (POIs) — Overture Maps, release `2026-06-17.0`

- S3: `s3://overturemaps-us-west-2/release/2026-06-17.0/theme=places/type=place/*`
- HTTP root: `https://overturemaps-us-west-2.s3.amazonaws.com/release/2026-06-17.0/theme=places/type=place/`
- License: CDLA Permissive 2.0
- Loader: `./scripts/10_extract_places.sh <berlin|toronto>` (DuckDB bbox scan; filter on
  `bbox.*` floats for parquet row-group pruning, never on `geometry`)
- Bboxes (lon_min,lat_min,lon_max,lat_max):
  - Berlin: `13.088,52.338,13.761,52.675` → 161,035 raw / 150,975 enriched
  - Toronto: `-79.639,43.581,-79.115,43.855` → 175,696 raw / 167,445 enriched

## Population (H3 res-8 grid) — Kontur, release `20231101`

- Germany: `https://geodata-eu-central-1-kontur-public.s3.amazonaws.com/kontur_datasets/kontur_population_DE_20231101.gpkg.gz`
- Canada: `https://geodata-eu-central-1-kontur-public.s3.amazonaws.com/kontur_datasets/kontur_population_CA_20231101.gpkg.gz`
- License: **CC BY 4.0 — attribution to Kontur is mandatory** (README + submission)
- Loader: `./scripts/11_extract_population.sh <DE|CA>` (GeoPackage is SQLite; the `h3`
  column is already res-8 — no spatial work needed)
- Cells in bbox after clip: Berlin 2,260 · Toronto 1,240

## Locality names — Overture Maps divisions, release `2026-06-17.0`

- S3: `s3://overturemaps-us-west-2/release/2026-06-17.0/theme=divisions/type=division_area/*`
- License: ODbL (OpenStreetMap-derived)
- Loader: `./scripts/23_build_districts.sh <city>` (DuckDB point-in-polygon of cell
  centers vs `subtype IN ('neighborhood','macrohood','locality')`, most specific wins)

## Buildings & addresses (demand axes) — Overture Maps, release `2026-06-17.0`

- S3: `s3://overturemaps-us-west-2/release/2026-06-17.0/theme=buildings/type=building/*`
  and `…/theme=addresses/type=address/*`
- License: ODbL
- Loader: `./scripts/12_extract_buildings.sh <city>` — aggregated to per-cell rollups
  **inside DuckDB** (community `h3` extension + `ST_Area_Spheroid`); the ~900k raw
  building rows never enter CockroachDB. Berlin capacity: 2,390 cells.
- Cells missing from a rollup keep NULL = unmeasured (absent ≠ zero).

## Walk catchments — Valhalla (self-hosted, Docker) over OSM extracts

- Router: `ghcr.io/gis-ops/docker-valhalla/valhalla` (container `regen-valhalla`, port 8002)
- Berlin PBF: `https://download.geofabrik.de/europe/germany/berlin-latest.osm.pbf`
- Toronto PBF: `https://download.bbbike.org/osm/bbbike/Toronto/Toronto.osm.pbf`
  (BBBike city extract — Geofabrik has no Toronto-only file; Ontario is ~10× bigger)
- License: ODbL
- Isochrones are computed **on demand per pick** by the `showCatchment` tool, and
  residents-within is a TS ray-cast over the city's ~2k cell centers — so there are
  no precomputed isochrone tables in the database at all.

## Category momentum — ohsome API (HeiGIT), OSM edit history

- API: `https://api.ohsome.org/v1/elements/count` (POST; bboxes + monthly `P1M`
  interval 2022-01→2026-07 + OSM tag filter per category)
- License: ODbL
- Loader: `./scripts/13_load_history.mjs <city>` → `poi_history` (11 categories ×
  55 months per city); momentum computed at query time by the `categoryTrend` tool.

## Deliberately excluded

- Overture roads (`theme=transportation`): a walkable-metres-per-cell rollup would
  make a plausible fourth demand axis, but nothing in the score reads it. Excluded
  until something does — an unused axis is weight the loader carries for free.
