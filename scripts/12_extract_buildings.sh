#!/usr/bin/env bash
# Aggregate Overture buildings + addresses to per-H3-cell rollups in DuckDB —
# capacity_m2 (floor area × floors) and addr_count feed the demand axes.
# The raw rows (≈900k buildings/city) never enter CockroachDB.
# Usage: ./scripts/12_extract_buildings.sh <city> [release]
set -euo pipefail

CITY="${1:?usage: 12_extract_buildings.sh <city> [release]}"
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

"$DUCKDB" -c "
INSTALL spatial; LOAD spatial;
INSTALL httpfs;  LOAD httpfs;
INSTALL h3 FROM community; LOAD h3;
SET s3_region='us-west-2';

-- capacity: spheroid area (m²) × floors (fallback height/3m, then 1 floor)
COPY (
  SELECT h3_latlng_to_cell(ST_Y(ST_Centroid(geometry)), ST_X(ST_Centroid(geometry)), 8) AS h3_8,
         SUM(ST_Area_Spheroid(geometry) * COALESCE(num_floors, CAST(height / 3.0 AS INTEGER), 1)) AS capacity_m2
  FROM read_parquet('s3://overturemaps-us-west-2/release/$RELEASE/theme=buildings/type=building/*', hive_partitioning=1)
  WHERE bbox.xmin >= $XMIN AND bbox.xmax <= $XMAX
    AND bbox.ymin >= $YMIN AND bbox.ymax <= $YMAX
  GROUP BY 1
) TO '$DATA/${CITY}_capacity.csv' (HEADER);

COPY (
  SELECT h3_latlng_to_cell(ST_Y(geometry), ST_X(geometry), 8) AS h3_8,
         COUNT(*) AS addr_count
  FROM read_parquet('s3://overturemaps-us-west-2/release/$RELEASE/theme=addresses/type=address/*', hive_partitioning=1)
  WHERE bbox.xmin >= $XMIN AND bbox.xmax <= $XMAX
    AND bbox.ymin >= $YMIN AND bbox.ymax <= $YMAX
  GROUP BY 1
) TO '$DATA/${CITY}_addresses.csv' (HEADER);
"
wc -l "$DATA/${CITY}_capacity.csv" "$DATA/${CITY}_addresses.csv"
