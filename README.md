# LaneMemory

**Freight runs on tribal knowledge. LaneMemory makes it transactional.**

A freight-dispatch copilot whose entire memory is **CockroachDB**: geo-pinned lane and site knowledge recalled because a shipment is *there*, dock-appointment bookings that cannot double-book under `SERIALIZABLE`, and every reroute sealed — in the same transaction — with the memories and live road events it rested on.

> Shipments, trucks, docks, and carriers are a **simulated exercise, disclosed in the UI** — over **real** infrastructure: Overture logistics facilities for the Greater Toronto Area and **live Ontario 511 road events** (every on-screen event carries its real fetch timestamp).

Status: under active build for the CockroachDB × AWS "Build with Agentic Memory" hackathon. Full README (architecture, the Slot Race, verification) lands with the submission.

## What's real tonight

- `db/migrations/0006_freight.sql` — facilities, docks, carriers, shipments, `road_events`, `dock_bookings` (the probe index **is** the interlock), decision journal, agent registry.
- `scripts/32_load_facilities.mjs` — 1,458 real logistics facilities (Overture places, freight/warehouse categories).
- `scripts/33_ingest_511.mjs` — live Ontario 511 snapshot: events, construction, truck rest areas, inspection stations, with provenance (`source`, `source_id`, `fetched_at`).

## Run it (data plane)

```bash
docker compose up -d                          # CockroachDB v26.2, single node, :26257

npm install
./scripts/10_extract_places.sh toronto && ./scripts/11_extract_population.sh CA
node scripts/20_enrich.mjs places toronto && node scripts/20_enrich.mjs population toronto
./scripts/23_build_districts.sh toronto

export DATABASE_URL='postgresql://root@localhost:26257/lane?sslmode=disable'
node scripts/30_load.mjs toronto              # base load + migrations
node scripts/32_load_facilities.mjs toronto   # real logistics facilities
node scripts/33_ingest_511.mjs                # live Ontario 511 snapshot
```

## Data attribution

Overture Maps (CDLA Permissive 2.0 / ODbL) · Kontur Population (CC BY 4.0) · OpenStreetMap contributors (ODbL) · Ontario 511 (Government of Ontario, [Open Government Licence – Ontario](https://www.ontario.ca/page/open-government-licence-ontario)) · basemap © CARTO.

Built on our open regenerative-map foundation (CockroachDB-backed geo-semantic agent memory with a map that assembles itself as the agent reasons).
