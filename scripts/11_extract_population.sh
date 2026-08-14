#!/usr/bin/env bash
# Download (cached) a Kontur population GeoPackage and dump (h3_hex, population) CSV.
# Kontur ships res-8 H3 ids in the `h3` column — no spatial work needed here;
# bbox clipping happens in 20_enrich.mjs via h3-js cell centers.
# Usage: ./scripts/11_extract_population.sh <CC>   (DE for Berlin, CA for Toronto)
set -euo pipefail

CC="${1:?usage: 11_extract_population.sh <country-code>}"
RELEASE="20231101" # pinned: cell ids and counts must stay stable across reloads
BASE="https://geodata-eu-central-1-kontur-public.s3.amazonaws.com/kontur_datasets"
CACHE="${TMPDIR:-/tmp}/regen-kontur"
OUT_DIR="$(dirname "$0")/data"
mkdir -p "$CACHE" "$OUT_DIR"

GZ="$CACHE/kontur_population_${CC}_${RELEASE}.gpkg.gz"
GPKG="${GZ%.gz}"

if [[ ! -s "$GPKG" ]]; then
  [[ -s "$GZ" ]] || curl -sSL --fail -o "$GZ" "$BASE/kontur_population_${CC}_${RELEASE}.gpkg.gz"
  gunzip -kf "$GZ"
fi

# GeoPackage is SQLite; find the data table (gpkg_contents) then dump.
TABLE=$(sqlite3 "$GPKG" "SELECT table_name FROM gpkg_contents WHERE data_type='features' LIMIT 1;")
OUT="$OUT_DIR/${CC}_population.csv"
sqlite3 -csv "$GPKG" "SELECT h3, population FROM \"$TABLE\";" > "$OUT"
wc -l "$OUT"
