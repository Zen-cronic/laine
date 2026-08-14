-- Freight-operations domain. The dock-booking ledger is memory: which carrier
-- holds which dock window, granted only with the evidence recalled at decision
-- time, refused under SERIALIZABLE when the windows would overlap.

CREATE TABLE IF NOT EXISTS facilities (
  id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gers_id  TEXT UNIQUE,             -- Overture GERS id; NULL for seeded demo DCs
  city     TEXT NOT NULL,
  category TEXT NOT NULL,           -- freight_and_cargo_service|warehouses|shipping_center|…
  name     TEXT,
  geog     GEOGRAPHY(POINT, 4326) NOT NULL,
  lon      FLOAT8 NOT NULL,
  lat      FLOAT8 NOT NULL,
  h3_8     INT8 NOT NULL,
  INDEX facilities_city_cat_h8 (city, category, h3_8),
  INVERTED INDEX facilities_geog (geog)
);

CREATE TABLE IF NOT EXISTS docks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id UUID NOT NULL REFERENCES facilities(id),
  name        TEXT NOT NULL,
  UNIQUE (facility_id, name)
);

CREATE TABLE IF NOT EXISTS carriers (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city      TEXT NOT NULL,
  name      TEXT NOT NULL,
  depot_lon FLOAT8 NOT NULL,
  depot_lat FLOAT8 NOT NULL
);

CREATE TABLE IF NOT EXISTS shipments (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city               TEXT NOT NULL,
  carrier_id         UUID REFERENCES carriers(id),
  origin_facility_id UUID REFERENCES facilities(id),
  dest_facility_id   UUID REFERENCES facilities(id),
  status             TEXT NOT NULL DEFAULT 'in_transit', -- in_transit|at_risk|rerouted|delivered
  geog               GEOGRAPHY(POINT, 4326) NOT NULL,    -- current truck position
  lon                FLOAT8 NOT NULL,
  lat                FLOAT8 NOT NULL,
  h3_8               INT8 NOT NULL,
  commodity          TEXT,
  value_cad          FLOAT8,
  sla_at             TIMESTAMPTZ,
  note               TEXT,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  INDEX shipments_city_status_h8 (city, status, h3_8)
);

-- Live Ontario 511 snapshots (keyless REST API; fetched_at makes the demo
-- replayable and every on-screen event traceable to a real fetch).
CREATE TABLE IF NOT EXISTS road_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source           TEXT NOT NULL,           -- ontario511:event|construction|truckrestarea|inspectionstation
  source_id        TEXT NOT NULL,
  kind             TEXT NOT NULL,           -- roadwork|closure|rest_area|inspection_station|…
  roadway          TEXT,
  direction        TEXT,
  description      TEXT,
  is_full_closure  BOOL NOT NULL DEFAULT false,
  lanes_affected   TEXT,
  encoded_polyline TEXT,
  geog             GEOGRAPHY(POINT, 4326) NOT NULL,
  lon              FLOAT8 NOT NULL,
  lat              FLOAT8 NOT NULL,
  h3_8             INT8 NOT NULL,
  starts_at        TIMESTAMPTZ,
  ends_at          TIMESTAMPTZ,
  updated_at       TIMESTAMPTZ,
  fetched_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source, source_id),
  INDEX road_events_kind_h8 (kind, h3_8),
  INVERTED INDEX road_events_geog (geog)
);

-- The probe index makes the interlock real: the booking transaction's overlap
-- probe reads exactly the (dock_id, window_start) spans a rival booking writes,
-- so under SERIALIZABLE two overlapping bookings cannot both commit (loser gets
-- 40001). Deliberately optimistic — no FOR UPDATE anywhere.
CREATE TABLE IF NOT EXISTS dock_bookings (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dock_id      UUID NOT NULL REFERENCES docks(id),
  carrier      TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'active', -- active|released
  window_start TIMESTAMPTZ NOT NULL,
  window_end   TIMESTAMPTZ NOT NULL,
  granted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  session_id   UUID,
  CHECK (window_start < window_end),
  INDEX dock_bookings_probe (dock_id, window_start)
);

-- Decision journal: what was decided and the exact memories/events/shipments it
-- rested on, sealed in the same transaction as the action it records.
CREATE TABLE IF NOT EXISTS decisions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  UUID NOT NULL,
  kind        TEXT NOT NULL,               -- reroute|booking|screening
  summary     TEXT NOT NULL,
  evidence    JSONB NOT NULL,              -- {memory_ids, event_ids, shipment_ids, recall_query, drive_minutes,…}
  booking_id  UUID REFERENCES dock_bookings(id),
  approved_by TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Agent registry: discovery + versioning for the fleet (dispatcher, carrier
-- agents, inbound screener), with last_seen touched on each tool invocation.
CREATE TABLE IF NOT EXISTS agents (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT UNIQUE NOT NULL,
  version    TEXT NOT NULL,
  kind       TEXT NOT NULL,                -- dispatcher|carrier|screener
  scopes     TEXT[] NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen  TIMESTAMPTZ
);

-- Provenance link from a memory to the facility it is about (recall path unchanged).
ALTER TABLE memories ADD COLUMN IF NOT EXISTS facility_id UUID;
