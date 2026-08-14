-- The memory layer: CRDB as the agent's persistent memory.
-- sessions/messages = durable transcript (OLTP); memories = episodic geo-semantic
-- memory whose recall is a bounded spatial predicate feeding a vector ordering.

CREATE TABLE IF NOT EXISTS sessions (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
  session_id UUID NOT NULL REFERENCES sessions(id),
  seq        INT8 NOT NULL,
  role       TEXT NOT NULL,
  parts      JSONB NOT NULL,          -- AI SDK UIMessage.parts, verbatim
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, seq)
);

CREATE TABLE IF NOT EXISTS memories (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL,
  kind       TEXT NOT NULL,           -- 'preference' | 'constraint' | 'site_note' | 'finding'
  text       TEXT NOT NULL,
  embedding  VECTOR(768) NOT NULL,    -- nomic-embed-text
  geog       GEOGRAPHY(POINT, 4326),  -- NULL = non-spatial memory
  h3_8       INT8,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  INDEX memories_sess_h8 (session_id, h3_8),
  INVERTED INDEX memories_geog (geog)
);

-- MUST exist before any row is inserted (backfill on a populated table blocks
-- writes, and IMPORT INTO is illegal on vector-indexed tables — memories are
-- runtime row-at-a-time INSERTs, the pattern C-SPANN wants).
-- Prefix column session_id is always equality-constrained in recall, which the
-- index requires, and it partitions the index per session.
CREATE VECTOR INDEX IF NOT EXISTS memories_vec
  ON memories (session_id, embedding vector_cosine_ops);
