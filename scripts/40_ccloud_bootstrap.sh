#!/usr/bin/env bash
# Provision LaneMemory's CockroachDB Cloud cluster and its SQL principals with
# the ccloud CLI. This is the real path the deployed app runs on — the cluster,
# the least-privilege application role, and the two carrier identities that the
# Slot Race proof authenticates as separately.
#
#   ./scripts/40_ccloud_bootstrap.sh [cluster-name] [database]
#
# Prerequisites: ccloud installed (https://cockroachlabs.cloud/docs/ccloud) and
# authenticated once via `ccloud auth login`. Idempotent: existing cluster,
# users, and database are reused rather than recreated.
set -euo pipefail

CLUSTER="${1:-crdb-hackathon}"
DATABASE="${2:-lanememory}"
CLOUD="aws"
REGION="us-east-1"

command -v ccloud >/dev/null || { echo "ccloud not found — install it first"; exit 1; }
ccloud auth whoami >/dev/null 2>&1 || { echo "not authenticated — run: ccloud auth login"; exit 1; }

# 1. Cluster (Basic serverless; survives the judging window on the free tier).
if ccloud cluster list --output json | grep -q "\"name\": *\"${CLUSTER}\""; then
  echo "cluster ${CLUSTER}: exists, reusing"
else
  echo "cluster ${CLUSTER}: creating (${CLOUD} ${REGION}, BASIC)"
  ccloud cluster create basic "${CLUSTER}" --cloud "${CLOUD}" --region "${REGION}"
fi

# 1b. Service account + API key. The docs describe the CLI as "authenticate with
#     a service account, and start driving infrastructure from your terminal" —
#     this is that path, and the same key authenticates the Managed MCP Server
#     non-interactively (see .mcp.json, which uses OAuth for local use so no
#     secret is ever committed). Skipped if the service account already exists.
SA_NAME="lanememory-ci"
SA_ID="$(ccloud service-account list --output json 2>/dev/null \
  | python3 -c "import json,sys;print(next((a['id'] for a in json.load(sys.stdin).get('services',[]) if a.get('name')=='${SA_NAME}'),''))" 2>/dev/null || true)"
if [ -z "${SA_ID}" ]; then
  echo "service account ${SA_NAME}: creating"
  ccloud service-account create "${SA_NAME}" --description "LaneMemory CI / MCP access"
  SA_ID="$(ccloud service-account list --output json \
    | python3 -c "import json,sys;print(next((a['id'] for a in json.load(sys.stdin).get('services',[]) if a.get('name')=='${SA_NAME}'),''))")"
  echo "  api key (save it now — shown once):"
  ccloud service-account api-key create "${SA_ID}" "lanememory-mcp"
else
  echo "service account ${SA_NAME}: exists (${SA_ID}), reusing"
fi

# 2. SQL principals. Passwords are generated here and never stored in the repo;
#    copy them into web/.env.local (gitignored) when the script prints them.
#    - regen_app  : the application role
#    - carrier_a/b: the two racing identities in web/scripts/test-slot-race.mts,
#                   each holding only what a booking agent needs
for USER in regen_app carrier_a carrier_b; do
  PASSWORD="$(openssl rand -base64 24 | tr -d '/+=')"
  echo "sql user ${USER}: setting password"
  ccloud cluster user create "${CLUSTER}" "${USER}" -p "${PASSWORD}" 2>/dev/null \
    || ccloud cluster user password "${CLUSTER}" "${USER}" -p "${PASSWORD}"
  echo "  ${USER} password: ${PASSWORD}"
done

# 3. Database + least privilege. The application role owns the schema; the
#    carrier identities may only probe and append to the booking ledger and the
#    decision journal — they cannot read memories, shipments, or facilities.
#    This is the restriction the Slot Race demonstrates, expressed as grants.
CONN="$(ccloud cluster sql "${CLUSTER}" --connection-string)"
cockroach sql --url "${CONN}" <<SQL
CREATE DATABASE IF NOT EXISTS ${DATABASE};
GRANT ALL ON DATABASE ${DATABASE} TO regen_app;
ALTER ROLE regen_app SET statement_timeout = '15s';
ALTER ROLE carrier_a SET statement_timeout = '5s';
ALTER ROLE carrier_b SET statement_timeout = '5s';
USE ${DATABASE};
GRANT SELECT, INSERT ON TABLE dock_bookings TO carrier_a, carrier_b;
GRANT INSERT            ON TABLE decisions     TO carrier_a, carrier_b;
GRANT SELECT            ON TABLE docks         TO carrier_a, carrier_b;
SQL

echo
echo "connection string (put in web/.env.local as DATABASE_URL, with the regen_app password):"
echo "${CONN}" | sed "s|/defaultdb|/${DATABASE}|"
echo
echo "next: node scripts/30_load.mjs toronto && node scripts/32_load_facilities.mjs toronto"
echo "      node scripts/33_ingest_511.mjs && (cd web && pnpm exec tsx scripts/seed-lanes.mts toronto)"
