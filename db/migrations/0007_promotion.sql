-- Institutional memory is what survived a human approval.
--
-- A dispatcher's observation is written to their OWN session and is invisible to
-- everyone else. It becomes institutional only when a human approves a decision
-- that CITED it — at which point it is copied into the organization's session,
-- stamped with who taught it and which approval promoted it. The model cannot
-- promote its own memories; only an approved decision can.
--
-- Promotion is an INSERT into the org session, deliberately NOT a `scope` column.
-- The C-SPANN vector index is prefixed on session_id, and a prefix must be
-- constrained by equality or IN with constants — a scope predicate would be a
-- non-prefix filter and silently drop the index. Copying keeps recall a single
-- indexed scan (`session_id IN (personal, org)`) and preserves the personal
-- original for audit.
--
-- These tables ship with `schema_locked = true` (a CockroachDB guard against
-- accidental online schema change), so each ALTER is bracketed by unlock/relock.

ALTER TABLE memories SET (schema_locked = false);

ALTER TABLE memories ADD COLUMN IF NOT EXISTS operator    TEXT;                            -- who taught it
ALTER TABLE memories ADD COLUMN IF NOT EXISTS observed_at TIMESTAMPTZ;                     -- when it was true
ALTER TABLE memories ADD COLUMN IF NOT EXISTS source_id   UUID REFERENCES memories(id);    -- the personal row this was promoted from
ALTER TABLE memories ADD COLUMN IF NOT EXISTS promoted_by UUID REFERENCES decisions(id);   -- the approval that promoted it
ALTER TABLE memories ADD COLUMN IF NOT EXISTS supersedes  UUID REFERENCES memories(id);    -- the institutional belief this replaces
ALTER TABLE memories ADD COLUMN IF NOT EXISTS confidence  FLOAT8 NOT NULL DEFAULT 0.5;

-- A personal memory is promoted at most once, no matter how many later decisions
-- cite it. Enforced by the database rather than by the promotion code, because
-- the promotion path runs inside a retryable SERIALIZABLE transaction.
CREATE UNIQUE INDEX IF NOT EXISTS memories_promoted_once
  ON memories (source_id) WHERE source_id IS NOT NULL;

ALTER TABLE memories SET (schema_locked = true);

-- The operator is the human principal a session belongs to. Personal memory is
-- scoped to their session; institutional memory is shared across all of them.
ALTER TABLE sessions SET (schema_locked = false);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS operator TEXT;
ALTER TABLE sessions SET (schema_locked = true);
