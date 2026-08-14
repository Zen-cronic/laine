-- Oversized-GeoJSON handle store (layers > 256 KiB stream as a handle; the browser
-- fetches /api/layers/[id]). Gzipped BYTES keeps values well under CRDB's ~1 MiB
-- per-value guidance for typical layers; TTL reaps hourly.
-- Reads must self-guard (expired rows are visible until the TTL cron fires):
--   WHERE created_at > now() - '1 hour'::INTERVAL
CREATE TABLE IF NOT EXISTS layers (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID,
  layer_id   TEXT NOT NULL,
  body_gz    BYTES NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
) WITH (ttl_expire_after = '1 hour', ttl_job_cron = '*/15 * * * *');
