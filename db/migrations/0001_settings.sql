-- One-time cluster prep. Idempotent.
-- On CockroachDB Cloud (Basic/Standard) this setting may be managed/pre-enabled;
-- the migration runner treats "unknown/forbidden setting" here as non-fatal.
SET CLUSTER SETTING feature.vector_index.enabled = true;
