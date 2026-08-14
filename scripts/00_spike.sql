-- Day-0 risk spike: run top-to-bottom against a scratch database.
-- Executed 2026-08-12 on cockroachdb/cockroach:latest = v26.2.5, Docker single node.
-- Outcome of every probe recorded inline. Cleanup at the bottom.
--
-- Summary of findings that changed the design:
--   * CRDB overload resolution is stricter than Postgres: DECIMAL literals/arithmetic
--     do NOT implicitly cast to FLOAT8. ST_MakePoint needs ::FLOAT8 args and
--     FLOAT8 / INT is an error -> cast denominators ::FLOAT8. (Probes 2, 7)
--   * The vector index is a HARD no-go when the statement has any non-prefix filter
--     (hint errors: 'index "…" cannot be used for this query'), and the query vector
--     must be a constant/placeholder, not a subquery expression. Recall query must be
--     the subquery form below (inner hinted vector top-k over-fetch, outer spatial
--     filter + re-sort). (Probe 2)
--   * Everything else passed as designed.

-- Probe 1: vector feature gate + vector index with prefix column  [PASS v26.2.5]
-- Setting still exists post-preview; CREATE VECTOR INDEX runs a background job.
SET CLUSTER SETTING feature.vector_index.enabled = true;

CREATE DATABASE IF NOT EXISTS spike;
USE spike;

CREATE TABLE spike_memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  embedding VECTOR(768) NOT NULL,
  geog GEOGRAPHY(POINT, 4326),
  h3_8 INT8,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  INDEX (session_id, h3_8),
  INVERTED INDEX (geog)
);
CREATE VECTOR INDEX spike_vec ON spike_memories (session_id, embedding vector_cosine_ops);

-- Probe 2: combined spatial+vector recall  [PASS with required query shape]
-- Seed: note the ::FLOAT8 casts — ST_MakePoint(DECIMAL, …) is a resolution error.
INSERT INTO spike_memories (session_id, kind, text, embedding, geog, h3_8)
SELECT
  CASE WHEN i % 4 = 0 THEN '00000000-0000-0000-0000-000000000002'::UUID
       ELSE '00000000-0000-0000-0000-000000000001'::UUID END,
  'site_note', 'note ' || i,
  ('[' || (SELECT string_agg(((j*i) % 97 / 97.0)::TEXT, ',') FROM generate_series(1,768) AS s(j)) || ']')::VECTOR(768),
  ST_SetSRID(ST_MakePoint((13.35 + (i%20)*0.005)::FLOAT8, (52.48 + (i%10)*0.005)::FLOAT8), 4326)::GEOGRAPHY,
  NULL
FROM generate_series(1,80) AS g(i);
ANALYZE spike_memories;

-- FINDINGS (EXPLAIN evidence, 2026-08-12):
--   a) ORDER BY embedding <=> <subquery-built vector>       -> exact scan (no vector search)
--   b) ORDER BY embedding <=> '<constant>'::VECTOR(768)     -> vector search, prefix span on session_id
--   c) (b) + ST_DWithin in WHERE                            -> planner falls back to exact scan
--   d) (c) with FROM spike_memories@spike_vec               -> ERROR: index cannot be used for this query
--   e) THE SHAPE THAT WORKS (vector search -> top-k -> spatial post-filter):
--        SELECT id, text, dist FROM (
--          SELECT id, text, geog, embedding <=> $4 AS dist
--          FROM memories@memories_vec
--          WHERE session_id = $1
--          ORDER BY embedding <=> $4
--          LIMIT 80                      -- over-fetch k*4
--        ) sub
--        WHERE geog IS NULL OR ST_DWithin(geog, $2::GEOGRAPHY, $3)
--        ORDER BY dist LIMIT 20;
--   At hackathon scale (≤ a few hundred memories/session) the un-hinted planner's
--   exact scan is also correct (perfect recall); the hint makes the vector index
--   demonstrably load-bearing.

-- Probe 3: percentile_cont WITHIN GROUP + FILTER  [PASS — no fallback needed]
CREATE TABLE spike_cells (h3_8 INT8 PRIMARY KEY, population FLOAT8, capacity_m2 FLOAT8);
INSERT INTO spike_cells
SELECT i,
  CASE WHEN i % 5 = 0 THEN NULL ELSE (i * 37 % 1000)::FLOAT8 END,
  CASE WHEN i % 3 = 0 THEN NULL ELSE (i * 53 % 5000)::FLOAT8 END
FROM generate_series(1, 4000) AS g(i);

SELECT
  percentile_cont(0.95) WITHIN GROUP (ORDER BY population)  FILTER (WHERE population  IS NOT NULL) AS pop_p95,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY capacity_m2) FILTER (WHERE capacity_m2 IS NOT NULL) AS cap_p95
FROM spike_cells;
-- -> 949.099… / 4748.7  [PASS]

-- Probe 4: h3-js -> INT8 -> node-pg round-trip  [PASS — see scratch probe4.mjs]
-- latLngToCell(52.5163, 13.3777, 8) = '881f1d4887fffff'
-- BigInt('0x'+hex).toString() = '613036919424548863' -> INT8 -> read back as string -> hex identical.
-- node-pg returns INT8 as STRING: keep cell ids as strings in TS everywhere.

-- Probe 5: nodelocal IMPORT with EWKT -> GEOGRAPHY  [PASS]
-- cockroach nodelocal upload /tmp/spike_places.csv spike_places.csv --insecure
-- IMPORT INTO … CSV DATA ('nodelocal://1/spike_places.csv') WITH skip='1';
-- EWKT column ("SRID=4326;POINT(13.401 52.501)") ingests into GEOGRAPHY(POINT,4326). 3 rows, job succeeded.

-- Probe 6: ST_DWithin uses the inverted index  [PASS]
CREATE TABLE spike_places (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gers_id TEXT, city TEXT NOT NULL, category TEXT NOT NULL, name TEXT,
  lon FLOAT8, lat FLOAT8,
  geog GEOGRAPHY(POINT, 4326),
  h3_8 INT8, h3_9 INT8,
  INDEX (city, category, h3_8),
  INVERTED INDEX (geog)
);
INSERT INTO spike_places (gers_id, city, category, name, lon, lat, geog, h3_8, h3_9)
SELECT 'syn'||i, 'berlin',
  CASE i%4 WHEN 0 THEN 'bakery' WHEN 1 THEN 'cafe' WHEN 2 THEN 'restaurant' ELSE 'bar' END, 'p'||i,
  (13.2 + (i%200)*0.002)::FLOAT8, (52.4 + ((i/200)%100)*0.002)::FLOAT8,
  ST_SetSRID(ST_MakePoint((13.2 + (i%200)*0.002)::FLOAT8, (52.4 + ((i/200)%100)*0.002)::FLOAT8),4326)::GEOGRAPHY,
  (i/50)::INT8, i::INT8
FROM generate_series(1,20000) AS g(i);
ANALYZE spike_places;

EXPLAIN SELECT count(*) FROM spike_places
WHERE ST_DWithin(geog, ST_SetSRID(ST_MakePoint(13.40, 52.50),4326)::GEOGRAPHY, 800.0);
-- -> inverted filter on geog_inverted_key, 22 spans, ~7.1% of table, then exact recheck.  [PASS]

-- Probe 7: full scoring CTE chain timing  [PASS — 25ms exec / 2ms plan]
-- (4,000 cells x 20,000 places x 28,000 neighbor rows; target was <300ms.)
-- NOTE the FLOAT8 casts: 100.0::FLOAT8 and /…::FLOAT8 are required (strict typing).
CREATE TABLE spike_neighbors (h3_8 INT8, nbr_h3_8 INT8, PRIMARY KEY (h3_8, nbr_h3_8));
INSERT INTO spike_neighbors
SELECT i, i + o FROM generate_series(1,4000) AS g(i), unnest(ARRAY[-3,-2,-1,0,1,2,3]) AS u(o);
ANALYZE spike_neighbors;

EXPLAIN ANALYZE
WITH candidates AS (
  SELECT h3_8, population, capacity_m2 FROM spike_cells WHERE population > 0
),
supply AS (
  SELECT n.h3_8, count(*)::FLOAT8 AS competitors
  FROM spike_neighbors n JOIN spike_places p ON p.h3_8 = n.nbr_h3_8
  WHERE p.city = 'berlin' AND p.category = 'bakery'
    AND n.h3_8 IN (SELECT h3_8 FROM candidates)
  GROUP BY n.h3_8
),
p95 AS (
  SELECT
    percentile_cont(0.95) WITHIN GROUP (ORDER BY population)  FILTER (WHERE population  IS NOT NULL) AS pop_p95,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY capacity_m2) FILTER (WHERE capacity_m2 IS NOT NULL) AS cap_p95,
    (SELECT COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY competitors), 1.0) FROM supply) AS sup_p95
  FROM candidates
),
normed AS (
  SELECT c.h3_8,
    least(100.0::FLOAT8, 100.0::FLOAT8 * c.population  / greatest(q.pop_p95, 1.0)::FLOAT8) AS pop_n,
    least(100.0::FLOAT8, 100.0::FLOAT8 * c.capacity_m2 / greatest(q.cap_p95, 1.0)::FLOAT8) AS cap_n,
    least(100.0::FLOAT8, 100.0::FLOAT8 * coalesce(s.competitors, 0.0) / greatest(q.sup_p95, 1.0)::FLOAT8) AS sup_n
  FROM candidates c CROSS JOIN p95 q LEFT JOIN supply s USING (h3_8)
),
scored AS (
  SELECT h3_8, pop_n, cap_n, sup_n,
    (coalesce(pop_n,0.0) + coalesce(cap_n,0.0))
      / greatest((pop_n IS NOT NULL)::INT + (cap_n IS NOT NULL)::INT, 1)::FLOAT8 AS demand
  FROM normed
)
SELECT h3_8, demand * (100.0::FLOAT8 - sup_n) / 100.0::FLOAT8 AS gap
FROM scored ORDER BY gap DESC, h3_8 ASC LIMIT 200;

-- Probe 8: TTL handle store + 3MB payload  [PASS]
-- (gen_random_bytes caps at 1024 bytes — use repeat() for synthetic payloads.)
CREATE TABLE spike_layers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID,
  layer_id TEXT NOT NULL,
  body_gz BYTES NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
) WITH (ttl_expire_after = '1 hour', ttl_job_cron = '*/15 * * * *');
INSERT INTO spike_layers (layer_id, body_gz) VALUES ('opportunity', repeat('geojson-payload-', 196608)::BYTES);
SELECT layer_id, length(body_gz) AS bytes FROM spike_layers;                        -- 3,145,728
SELECT label, schedule_status FROM [SHOW SCHEDULES] WHERE label LIKE '%ttl%';       -- ACTIVE
-- Reads must self-guard until the cron fires: WHERE created_at > now() - '1 hour'::INTERVAL

-- Cleanup
USE defaultdb;
DROP DATABASE spike CASCADE;
