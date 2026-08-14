#!/usr/bin/env bash
# Extract Overture places for one city bbox to NDJSON.
# Usage: ./scripts/10_extract_places.sh <city> [release]
# Bboxes are duplicated in scripts/lib/cities.mjs — keep the two in sync.
set -euo pipefail

CITY="${1:?usage: 10_extract_places.sh <city> [release]}"
RELEASE="${2:-2026-06-17.0}" # pinned for reproducible counts; releases rotate — see db/DATA_SOURCES.md
DUCKDB="${DUCKDB:-$HOME/.local/bin/duckdb}"
OUT_DIR="$(dirname "$0")/data"
mkdir -p "$OUT_DIR"

case "$CITY" in
  # bbox: lon_min,lat_min,lon_max,lat_max
  berlin)   BBOX="13.088,52.338,13.761,52.675" ;;
  toronto)  BBOX="-79.639,43.581,-79.115,43.855" ;;
  portland) BBOX="-122.85,45.42,-122.47,45.65" ;;
  seattle)  BBOX="-122.44,47.49,-122.22,47.74" ;;
  *) echo "unknown city: $CITY" >&2; exit 1 ;;
esac
IFS=',' read -r XMIN YMIN XMAX YMAX <<<"$BBOX"

OUT="$OUT_DIR/${CITY}_places.ndjson"
echo "extracting $CITY (release $RELEASE, bbox $BBOX) -> $OUT"

"$DUCKDB" -c "
INSTALL spatial; LOAD spatial;
INSTALL httpfs;  LOAD httpfs;
SET s3_region='us-west-2';
COPY (
  SELECT
    id,
    names.primary      AS name,
    categories.primary AS category,
    confidence,
    ST_X(geometry)     AS lon,
    ST_Y(geometry)     AS lat
  FROM read_parquet('s3://overturemaps-us-west-2/release/$RELEASE/theme=places/type=place/*', hive_partitioning=1)
  -- Filter on bbox.* floats (parquet row-group pruning), never on geometry.
  WHERE bbox.xmin >= $XMIN AND bbox.xmax <= $XMAX
    AND bbox.ymin >= $YMIN AND bbox.ymax <= $YMAX
) TO '$OUT' (FORMAT JSON);
"

wc -l "$OUT"
