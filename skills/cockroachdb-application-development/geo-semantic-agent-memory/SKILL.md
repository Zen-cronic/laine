---
name: geo-semantic-agent-memory
description: Designs an agent memory layer on CockroachDB that recalls by meaning AND place in one indexed scan, and that cannot record an action without the evidence it rested on. Covers C-SPANN vector indexes with a session-id prefix for multi-tenant recall, the spatial-bound-outside-vector-order query shape CockroachDB requires (there is no spatial KNN), promotion of personal memory into institutional memory on human approval, row-level TTL as a forgetting curve, and a SERIALIZABLE interlock that refuses two agents competing for the same exclusive resource. Use when building agent memory on CockroachDB, when recall must be scoped per user and per organization, when memories carry a location, or when two agents can contend for one bookable resource.
compatibility: "CockroachDB >= 25.2 for VECTOR columns and C-SPANN vector indexes (feature.vector_index.enabled). GEOGRAPHY, inverted indexes, row-level TTL, and SERIALIZABLE are available in all supported versions. Requires a live connection to create indexes."
metadata:
  author: lanememory
  version: "1.0"
---

# Geo-Semantic Agent Memory on CockroachDB

Guides the design of an agent memory layer where a single database holds the embedding, the geography, the durable transcript, and the decision journal — so recall joins *meaning* to *place*, and the action an agent takes cannot be separated from the memory that justified it.

**Complement to other skills:** for SQL syntax and schema design see [cockroachdb-sql](../../cockroachdb-query-and-schema-design/cockroachdb-sql/SKILL.md); for retry, pooling, and transaction scoping see [designing-application-transactions](../designing-application-transactions/SKILL.md).

## When to Use This Skill

- Building long-term memory for an agent on CockroachDB rather than a separate vector store
- Recall must be scoped to a user *and* to their organization in one query
- Memories carry a location and should be recalled because the user is near them
- An agent writes memories that should become institutional knowledge only after a human approves something that rests on them
- Two or more agents can compete for one exclusive resource (an appointment slot, a lockout, a seat) and must never both win
- Memory should decay unless something durable depended on it

## Prerequisites

- CockroachDB cluster with `SET CLUSTER SETTING feature.vector_index.enabled = true`
- An embedding provider with a fixed dimension known at schema-creation time
- Familiarity with SERIALIZABLE isolation and client-side retry on `40001`

## Steps

### 1. Put the embedding, the geography, and the text in one row

One row is one memory. Do not split the vector into a separate store — the whole point is that a memory and the action taken on it can commit together.

```sql
CREATE TABLE memories (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL,          -- the recall tenant key (see step 2)
  kind       TEXT NOT NULL,          -- constraint | finding | site_note | preference
  text       TEXT NOT NULL,
  embedding  VECTOR(768) NOT NULL,   -- dimension is fixed at DDL time; see step 7
  geog       GEOGRAPHY(POINT, 4326), -- NULL = not about a place
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  INVERTED INDEX memories_geog (geog)
);
```

### 2. Create the vector index with a prefix column — and create it BEFORE inserting

The prefix column is what makes one index serve many tenants. It also has hard rules that shape the query you can write.

```sql
CREATE VECTOR INDEX memories_vec ON memories (session_id, embedding vector_cosine_ops);
```

**Two constraints worth learning before you hit them:**

- **Create the index before the table has rows.** Backfilling a vector index on a populated table blocks writes for the duration, and `IMPORT INTO` is rejected on a table carrying a vector index. Order your migrations so the index exists first and load through `INSERT`.
- **The prefix must be constrained by equality or `IN` with constant values.** A volatile expression (`gen_random_uuid()`), a join, or a range predicate on the prefix will not use the index. The optimizer will silently fall back to a full scan unless you pin it — so pin it and guard it (step 6).

### 3. Recall: bound spatially OUTSIDE, order by vector INSIDE

**CockroachDB has no spatial KNN.** You cannot ask for "nearest by distance and most similar by meaning" in one operator. The shape that works — and this is the mechanism, not a workaround — is a hinted vector top-k as a subquery, over-fetched, with the spatial predicate applied outside it:

```sql
SELECT id, kind, text, dist FROM (
  SELECT id, kind, text, geog, embedding <=> $1 AS dist
  FROM memories@memories_vec
  WHERE session_id IN ($2, $3)      -- personal + institutional, ONE indexed scan
  ORDER BY embedding <=> $1
  LIMIT 24                          -- over-fetch: k * 4
) sub
WHERE geog IS NULL OR ST_DWithin(geog, $4, $5)
ORDER BY dist
LIMIT 6;
```

**Why each piece:**

- `IN ($2, $3)` — the prefix accepts `IN`, so a user's own memory and their organization's shared memory are retrieved in a single indexed scan. This is the multi-tenant trick: no second query, no application-side merge, no re-ranking.
- **Over-fetch `k * 4`** — the spatial predicate runs *after* the vector ordering, so it discards rows. Fetch more than you need or a tight radius returns an empty result while relevant memories sit just past the limit.
- `geog IS NULL OR ...` — a memory with no location is universally relevant. Excluding NULL geography silently drops every general preference the moment you add a spatial bound.
- The `@memories_vec` hint keeps the plan honest under changing statistics.

Verify with `EXPLAIN` that the plan contains a `vector search` node with the expected `prefix spans`. Do not assume it.

### 4. Make institutional memory something that must be earned

An agent that can promote its own memories to organization-wide scope will eventually promote a hallucination. Tie promotion to a human decision instead:

```sql
ALTER TABLE memories ADD COLUMN operator    TEXT;                           -- who taught it
ALTER TABLE memories ADD COLUMN source_id   UUID REFERENCES memories(id);   -- the personal row
ALTER TABLE memories ADD COLUMN promoted_by UUID REFERENCES decisions(id);  -- the approval
ALTER TABLE memories ADD COLUMN supersedes  UUID REFERENCES memories(id);
```

When a human approves an action, copy every memory that action **cited** into the organization's session, carrying its provenance:

```sql
INSERT INTO memories (session_id, kind, text, embedding, geog, operator, source_id, promoted_by)
SELECT $1 /* org session */, m.kind, m.text, m.embedding, m.geog,
       m.operator, m.id, $2 /* decision id */
FROM memories m
WHERE m.id = ANY($3::UUID[]);       -- the ids the approved decision cited
```

**Promote by INSERT into the organization's session, not by flipping a scope column.** The vector index prefix is `session_id`; a scope column would force a non-prefix filter and lose the index. Copying keeps recall a single indexed scan and preserves the personal original for audit.

### 5. Use row-level TTL as the forgetting curve

Memory that nothing ever depended on should expire. Memory that a human relied on should not.

```sql
-- Unpromoted observations decay; anything promoted is copied into the org
-- session, which carries no TTL and therefore persists.
ALTER TABLE memories SET (ttl_expiration_expression =
  '(CASE WHEN kind = ''constraint'' THEN created_at + INTERVAL ''100 years''
         ELSE created_at + INTERVAL ''30 days'' END)::TIMESTAMPTZ');
```

TTL deletion is asynchronous, so a row can outlive its expiry briefly. If exactness matters at read time, repeat the predicate in the query rather than trusting the reaper.

### 6. Guard the query plan in CI

A vector index that silently stops being used degrades into a full scan that still returns *plausible* results — the worst failure mode available, because nothing errors.

```js
const plan = await pool.query(`EXPLAIN ${RECALL_SQL}`);
const text = plan.rows.map((r) => Object.values(r)[0]).join("\n");
if (!text.includes("vector search")) throw new Error("recall fell off memories_vec");
```

Run it against every environment you deploy to, not just locally. Statistics differ.

### 7. Fix the embedding dimension in the schema, and treat a provider swap as a migration

`VECTOR(n)` is fixed at DDL time. Changing embedding providers changes `n` (768 and 1024 are both common), and every existing row's vector is meaningless under the new model regardless. A provider switch is: new column or new table, rebuild the vector index, re-embed every row, re-run the plan guard. Design for it explicitly rather than discovering it behind a config flag.

### 8. Refuse two agents competing for one resource — with isolation, not with locks

When memory drives an action over an exclusive resource, two agents can both check, both see it free, and both act. That is textbook write skew, and SERIALIZABLE is what prevents it.

```sql
BEGIN ISOLATION LEVEL SERIALIZABLE;
  -- Optimistic overlap probe. Deliberately NO SELECT FOR UPDATE.
  SELECT DISTINCT holder FROM bookings@bookings_probe
   WHERE resource_id = $1 AND status = 'active'
     AND window_start < $3 AND window_end > $2;
  -- ... if clear: insert the booking AND the decision that justifies it ...
COMMIT;
```

**Design notes that make this work:**

- **Index the probe so its read set is exactly the rival's write set.** An index on `(resource_id, window_start)` means the probe scans the span a competing insert writes into — that overlap is what the isolation engine detects.
- **Do not reach for `SELECT ... FOR UPDATE` here.** Pessimistic locking serializes the contenders invisibly: the second agent waits, then succeeds, and you never learn that two agents wanted the same slot. Optimistic execution surfaces the conflict as a real `40001` that you can refuse, log, and explain. (Locking is the right tool for a *hot row* being incremented; it is the wrong tool when the conflict itself is information.)
- **Insert the action and its evidence in the same transaction.** A booking cannot exist without the decision recording why, and the decision cannot exist without the booking. Kill the process mid-transaction and neither exists.
- **Retry with exponential backoff and jitter**, and treat `40003` (ambiguous commit) as non-retryable — re-running a non-idempotent insert can double-book. On retry, the fresh probe sees the winner's committed row and returns a clean business refusal naming the holder.

## Decision Guide

| Need | Pattern |
|---|---|
| Recall by meaning, one tenant | Vector index with `session_id` prefix, equality predicate |
| Recall across personal + organization | Same index, `session_id IN (personal, org)` — one scan |
| Recall by meaning near a place | Vector top-k over-fetched inside, `ST_DWithin` outside |
| A memory that should outlive the session | Promote on human approval, copy into the org session |
| A memory nothing depended on | Row-level TTL |
| Two agents, one exclusive resource | SERIALIZABLE + optimistic probe on a covering index |
| Provider/dimension change | Migration: new vector column, rebuild index, re-embed |

## Safety Considerations

- Never let the model choose which memories get promoted; bind promotion to an approved decision.
- Never let the model supply row ids or coordinates back into a query — re-resolve them server-side from the same source, or it will eventually cite something that does not exist.
- Do not fabricate a distance or a score for a memory with NULL geography; absent is not zero.
- Inline a query vector as a literal only if you build it yourself; never interpolate user text into SQL.
- A vector index falling back to a full scan returns plausible-but-unranked results silently — the plan guard in step 6 is the only thing that catches it.

## References

- [Vector indexes](https://www.cockroachlabs.com/docs/v26.2/vector-indexes)
- [CockroachDB and AI](https://www.cockroachlabs.com/docs/v26.2/cockroachdb-and-ai.html)
- [Spatial functions](https://www.cockroachlabs.com/docs/stable/functions-and-operators#spatial-functions)
- [Row-level TTL](https://www.cockroachlabs.com/docs/stable/row-level-ttl)
- [Transactions and SERIALIZABLE isolation](https://www.cockroachlabs.com/docs/stable/transactions)
- [Advanced client-side transaction retries](https://www.cockroachlabs.com/docs/stable/advanced-client-side-transaction-retries)
