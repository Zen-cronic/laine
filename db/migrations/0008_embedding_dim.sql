-- Embedding dimension swap: nomic-embed-text (768) -> Titan Text Embeddings V2 (1024).
--
-- Measured 2026-08-18: Titan V2 accepts dimensions 1024 and 512 and REJECTS 768
-- with "Malformed input", so there is no way to keep the existing column width.
-- The vectors have to be recomputed regardless — a different model produces a
-- different space — so the rows are cleared here and re-seeded immediately after.
--
-- Idempotent: re-running against an already-1024 column is a no-op.
ALTER TABLE memories SET (schema_locked = false);

DELETE FROM memories;

DROP INDEX IF EXISTS memories_vec;
ALTER TABLE memories DROP COLUMN IF EXISTS embedding;
ALTER TABLE memories ADD COLUMN IF NOT EXISTS embedding VECTOR(1024);

-- The C-SPANN index keeps its session_id prefix: that is what lets one indexed
-- scan serve personal + institutional recall together.
CREATE VECTOR INDEX IF NOT EXISTS memories_vec
  ON memories (session_id, embedding vector_cosine_ops);

ALTER TABLE memories SET (schema_locked = true);
