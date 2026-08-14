#!/usr/bin/env bash
# Resolve each populated cell to a locality name: point-in-polygon of cell
# centers against Overture division areas, entirely inside DuckDB spatial.
# Depends on data/<city>_cells.csv (from 20_enrich.mjs population).
# Usage: ./scripts/23_build_districts.sh <city> [release]
set -euo pipefail

CITY="${1:?usage: 23_build_districts.sh <city> [release]}"
RELEASE="${2:-2026-06-17.0}"
DUCKDB="${DUCKDB:-$HOME/.local/bin/duckdb}"
DATA="$(dirname "$0")/data"

case "$CITY" in
  berlin)   BBOX="13.088,52.338,13.761,52.675" ;;
  toronto)  BBOX="-79.639,43.581,-79.115,43.855" ;;
  portland) BBOX="-122.85,45.42,-122.47,45.65" ;;
  seattle)  BBOX="-122.44,47.49,-122.22,47.74" ;;
  *) echo "unknown city: $CITY" >&2; exit 1 ;;
esac
IFS=',' read -r XMIN YMIN XMAX YMAX <<<"$BBOX"

# Cell centers come from h3-js (node), because DuckDB has no H3 by default.
node "$(dirname "$0")/24_cell_centers.mjs" "$CITY"

"$DUCKDB" -c "
INSTALL spatial; LOAD spatial;
INSTALL httpfs;  LOAD httpfs;
SET s3_region='us-west-2';
CREATE TABLE divisions AS
  SELECT names.primary AS locality, subtype, geometry
  FROM read_parquet('s3://overturemaps-us-west-2/release/$RELEASE/theme=divisions/type=division_area/*', hive_partitioning=1)
  WHERE bbox.xmin <= $XMAX AND bbox.xmax >= $XMIN
    AND bbox.ymin <= $YMAX AND bbox.ymax >= $YMIN
    AND subtype IN ('macrohood', 'locality', 'neighborhood');
CREATE TABLE centers AS
  SELECT * FROM read_csv('$DATA/${CITY}_cell_centers.csv', header=true,
                         columns={'h3_8':'VARCHAR','lon':'DOUBLE','lat':'DOUBLE'});
COPY (
  SELECT '$CITY' AS city, c.h3_8,
         -- Prefer the most specific containing division (neighborhood > macrohood > locality)
         arg_max(d.locality, CASE d.subtype WHEN 'neighborhood' THEN 3 WHEN 'macrohood' THEN 2 ELSE 1 END) AS locality
  FROM centers c
  JOIN divisions d ON ST_Contains(d.geometry, ST_Point(c.lon, c.lat))
  GROUP BY c.h3_8
) TO '$DATA/${CITY}_districts.csv' (HEADER);
"
wc -l "$DATA/${CITY}_districts.csv"
