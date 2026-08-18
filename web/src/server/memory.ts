import { latLngToCell } from "h3-js";
import type { FeatureCollection } from "geojson";
import type { PoolClient } from "pg";
import type { RegenUIMessage } from "../ai/types";
import { db } from "./db";
import { embed, EMBEDDING_DIM, toVectorLiteral } from "./embeddings";

// CRDB as the agent's memory: sessions/messages are the durable transcript
// (OLTP), memories are episodic geo-semantic memory. Recall is THE signature
// query — CRDB has no spatial KNN, so "bounded spatial predicate feeding a
// vector ordering" is the mechanism (shape verified in scripts/00_spike.sql
// probe 2e: hinted vector top-k over-fetch inside, spatial post-filter outside).
//
// How far to over-fetch before the spatial post-filter. Raising this trades a
// slightly wider index scan for recall that actually finds what is nearby;
// leaving it at the un-bounded default silently returns one row where four
// qualify.
const SPATIAL_OVERFETCH = 16;

export async function ensureSession(
  id: string | undefined,
  opts: { city?: string; operator?: string } = {},
) {
  const { city, operator } = opts;
  if (id) {
    const { rows } = await db.query("SELECT id FROM sessions WHERE id = $1", [id]);
    if (rows.length > 0) {
      // Keep the operator current: the same browser session can be handed to a
      // different dispatcher, and personal memory must follow the person.
      if (operator) await db.query("UPDATE sessions SET operator = $2 WHERE id = $1", [id, operator]);
      return id;
    }
    await db.query(
      "INSERT INTO sessions (id, city, operator) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING",
      [id, city ?? null, operator ?? null],
    );
    return id;
  }
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO sessions (city, operator) VALUES ($1, $2) RETURNING id",
    [city ?? null, operator ?? null],
  );
  return rows[0].id;
}

export async function saveMessages(sessionId: string, messages: RegenUIMessage[]) {
  // Whole UIMessage as JSONB per seq — data-map parts ride along, which is what
  // makes the map rebuild itself from the transcript on reload.
  const BATCH = 50;
  for (let i = 0; i < messages.length; i += BATCH) {
    const chunk = messages.slice(i, i + BATCH);
    const params: unknown[] = [];
    const tuples = chunk.map((m, j) => {
      params.push(sessionId, i + j, m.role, JSON.stringify(m));
      const n = j * 4;
      return `($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4})`;
    });
    await db.query(
      `UPSERT INTO messages (session_id, seq, role, parts) VALUES ${tuples.join(",")}`,
      params,
    );
  }
}

export async function loadMessages(sessionId: string): Promise<RegenUIMessage[]> {
  const { rows } = await db.query<{ parts: RegenUIMessage }>(
    "SELECT parts FROM messages WHERE session_id = $1 ORDER BY seq ASC",
    [sessionId],
  );
  return rows.map((r) => r.parts);
}

export type MemoryRow = {
  id: string;
  kind: string;
  text: string;
  h3_8: string | null;
  created_at: string;
  lon: number | null;
  lat: number | null;
  dist?: number;
  session_id?: string;
  operator?: string | null;
  promoted_by?: string | null;
};

export async function writeMemory(
  sessionId: string,
  m: { kind: string; text: string; lon?: number; lat?: number; operator?: string },
): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  const vec = await embed(m.text);
  // Name the provider that actually failed. This message blamed Ollama even
  // when the provider was Bedrock, which sent a real credential failure looking
  // for a container that was never involved.
  if (!vec) {
    const provider = process.env.EMBEDDINGS_PROVIDER ?? "ollama";
    return { ok: false, reason: `embedding service unavailable (provider: ${provider})` };
  }
  const spatial = Number.isFinite(m.lon) && Number.isFinite(m.lat);
  const geoCols = spatial ? "$5::GEOGRAPHY, $6" : "NULL, NULL";
  const opParam = spatial ? "$7" : "$5";
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO memories (session_id, kind, text, embedding, geog, h3_8, operator, observed_at)
     VALUES ($1, $2, $3, $4::VECTOR(${EMBEDDING_DIM}), ${geoCols}, ${opParam}, now())
     RETURNING id`,
    spatial
      ? [
          sessionId, m.kind, m.text, toVectorLiteral(vec),
          `SRID=4326;POINT(${m.lon} ${m.lat})`,
          BigInt("0x" + latLngToCell(m.lat!, m.lon!, 8)).toString(),
          m.operator ?? null,
        ]
      : [sessionId, m.kind, m.text, toVectorLiteral(vec), m.operator ?? null],
  );
  return { ok: true, id: rows[0].id };
}

// Promote personal memories into institutional memory. MUST be called with the
// approving decision's client, inside that decision's transaction: a memory that
// became institutional on the strength of a decision that then rolled back would
// be knowledge the organization never actually agreed to.
//
// Copies into the org session rather than flipping a scope column — see
// db/migrations/0007_promotion.sql for why the vector index forces this.
export async function promoteMemories(
  client: PoolClient,
  opts: { memoryIds: string[]; orgSessionId: string; decisionId: string; operator?: string | null },
): Promise<{ id: string; text: string }[]> {
  if (opts.memoryIds.length === 0) return [];
  const { rows } = await client.query<{ id: string; text: string }>(
    `INSERT INTO memories (session_id, kind, text, embedding, geog, h3_8, facility_id,
                           operator, observed_at, source_id, promoted_by, confidence)
     SELECT $1, m.kind, m.text, m.embedding, m.geog, m.h3_8, m.facility_id,
            coalesce(m.operator, $4), coalesce(m.observed_at, m.created_at),
            m.id, $3, 0.75
     FROM memories m
     WHERE m.id = ANY($2::UUID[])
       AND m.session_id <> $1              -- already institutional
       AND m.source_id IS NULL             -- never promote a promotion
       AND NOT EXISTS (                    -- and never promote the same row twice
         SELECT 1 FROM memories p WHERE p.source_id = m.id
       )
     RETURNING id, text`,
    [opts.orgSessionId, opts.memoryIds, opts.decisionId, opts.operator ?? null],
  );
  return rows;
}

export async function recallMemories(
  sessionIds: string | string[],
  query: string,
  opts: { lon?: number; lat?: number; radiusM?: number; k?: number } = {},
): Promise<{ memories: MemoryRow[]; mode: "semantic" | "recent" }> {
  // The C-SPANN prefix column accepts = or IN — passing [user session, org
  // session] recalls personal AND institutional memory in one indexed scan.
  const ids = Array.isArray(sessionIds) ? sessionIds : [sessionIds];
  const k = opts.k ?? 6;
  const spatial = Number.isFinite(opts.lon) && Number.isFinite(opts.lat);
  const radius = opts.radiusM ?? 2500;
  const vec = await embed(query);

  if (!vec) {
    // Degraded mode: most recent memories, still spatially bounded if asked.
    const { rows } = await db.query<MemoryRow>(
      `SELECT id, kind, text, h3_8, created_at, session_id, operator, promoted_by,
              ST_X(geog::GEOMETRY) AS lon, ST_Y(geog::GEOMETRY) AS lat
       FROM memories WHERE session_id = ANY($1::UUID[])
       ${spatial ? "AND (geog IS NULL OR ST_DWithin(geog, $3::GEOGRAPHY, $4))" : ""}
       ORDER BY created_at DESC LIMIT $2`,
      spatial
        ? [ids, k, `SRID=4326;POINT(${opts.lon} ${opts.lat})`, radius]
        : [ids, k],
    );
    return { memories: rows, mode: "recent" };
  }

  // The vector literal is inlined (numbers only): the vector index requires a
  // constant query vector, and the @memories_vec hint keeps C-SPANN load-bearing
  // (the un-hinted planner prefers an exact scan at small row counts). The IN
  // list is inlined for the same reason — prefix constraints must be constants.
  const lit = toVectorLiteral(vec);
  const idList = ids.map((s) => `'${s.replace(/[^0-9a-f-]/gi, "")}'`).join(",");
  const { rows } = await db.query<MemoryRow>(
    `SELECT id, kind, text, h3_8, created_at, dist, session_id, operator, promoted_by,
            ST_X(geog::GEOMETRY) AS lon, ST_Y(geog::GEOMETRY) AS lat
     FROM (
       SELECT id, kind, text, h3_8, created_at, geog, session_id, operator, promoted_by,
              embedding <=> '${lit}'::VECTOR(${EMBEDDING_DIM}) AS dist
       FROM memories@memories_vec
       WHERE session_id IN (${idList})
       ORDER BY embedding <=> '${lit}'::VECTOR(${EMBEDDING_DIM})
       LIMIT $1
     ) sub
     ${spatial ? "WHERE geog IS NULL OR ST_DWithin(geog, $2::GEOGRAPHY, $3)" : ""}
     ORDER BY dist ASC LIMIT $${spatial ? 4 : 2}`,
    // The over-fetch multiplier has to scale with how much the outer filter
    // throws away. Un-bounded recall discards nothing, so k*4 is plenty. A
    // spatial bound is brutally selective — the nearest memories are usually
    // NOT the top vector matches — so k*4 collapses to almost nothing.
    // Measured 2026-08-18: four memories sat inside a 15 km bound and recall
    // returned ONE, because the other three ranked below the 16-row cut.
    spatial
      ? [k * SPATIAL_OVERFETCH, `SRID=4326;POINT(${opts.lon} ${opts.lat})`, radius, k]
      : [k * 4, k],
  );
  return { memories: rows, mode: "semantic" };
}

export async function memoriesGeoJSON(sessionIds: string | string[]): Promise<{
  geojson: FeatureCollection;
  count: number;
}> {
  const ids = Array.isArray(sessionIds) ? sessionIds : [sessionIds];
  const { rows } = await db.query<{ kind: string; text: string; lon: number; lat: number }>(
    `SELECT kind, text, ST_X(geog::GEOMETRY) AS lon, ST_Y(geog::GEOMETRY) AS lat
     FROM memories WHERE session_id = ANY($1::UUID[]) AND geog IS NOT NULL
     ORDER BY created_at ASC`,
    [ids],
  );
  return {
    count: rows.length,
    geojson: {
      type: "FeatureCollection",
      features: rows.map((r, idx) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [r.lon, r.lat] },
        properties: { kind: r.kind, text: r.text, idx },
      })),
    },
  };
}
