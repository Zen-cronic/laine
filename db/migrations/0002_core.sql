-- Core geospatial tables. All H3 ids are INT8 (h3-js hex -> BigInt decimal at load;
-- node-pg reads INT8 back as string — cell ids stay strings in TS).

CREATE TABLE IF NOT EXISTS places (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gers_id    TEXT UNIQUE,
  city       TEXT NOT NULL,
  category   TEXT NOT NULL,          -- Overture categories.primary, kept raw
  name       TEXT,
  lon        FLOAT8 NOT NULL,
  lat        FLOAT8 NOT NULL,
  geog       GEOGRAPHY(POINT, 4326) NOT NULL,
  h3_8       INT8 NOT NULL,
  h3_9       INT8 NOT NULL,
  confidence FLOAT4,
  embedding  VECTOR(768),            -- nullable, unindexed: keeps IMPORT INTO legal
  INDEX places_city_cat_h8 (city, category, h3_8),
  INDEX places_h8 (h3_8),
  INVERTED INDEX places_geog (geog)
);

CREATE TABLE IF NOT EXISTS population (
  city       TEXT NOT NULL,          -- for idempotent per-city reloads
  h3_8       INT8 NOT NULL,          -- Kontur is res-8 already
  population FLOAT8 NOT NULL,
  PRIMARY KEY (city, h3_8)
);

-- Per-cell demand rollup, written by the loader (CockroachDB materialized views
-- are manual-refresh, so the aggregation happens once at load time).
-- NULL = axis unmeasured for this cell (absent != zero, enforced from here up).
CREATE TABLE IF NOT EXISTS cell_stats (
  city        TEXT NOT NULL,
  h3_8        INT8 NOT NULL,
  population  FLOAT8,
  capacity_m2 FLOAT8,
  addr_count  INT8,
  PRIMARY KEY (city, h3_8)
);

-- k-ring(1) as a relation (h3-js gridDisk at build time; replaces arrayJoin(h3kRing)).
CREATE TABLE IF NOT EXISTS cell_neighbors (
  h3_8     INT8 NOT NULL,
  nbr_h3_8 INT8 NOT NULL,
  PRIMARY KEY (h3_8, nbr_h3_8)
);

-- Anti-hallucination place names: the agent may only name places/districts a tool returned.
CREATE TABLE IF NOT EXISTS districts (
  city     TEXT NOT NULL,
  h3_8     INT8 NOT NULL,
  locality TEXT NOT NULL,
  PRIMARY KEY (city, h3_8)
);

-- Hand-authored complementarity weights (editorial; never multiplied into gap).
CREATE TABLE IF NOT EXISTS affinity (
  category        TEXT NOT NULL,
  anchor_category TEXT NOT NULL,
  weight          FLOAT4 NOT NULL,
  PRIMARY KEY (category, anchor_category)
);
