import { latLngToCell } from "h3-js";
import type { FeatureCollection } from "geojson";
import type { RegenUIMessage } from "../ai/types";
import { db } from "./db";
import { embed, EMBEDDING_DIM, toVectorLiteral } from "./embeddings";

// CRDB as the agent's memory: sessions/messages are the durable transcript
// (OLTP), memories are episodic geo-semantic memory. Recall is THE signature
// query — CRDB has no spatial KNN, so "bounded spatial predicate feeding a
// vector ordering" is the mechanism (shape verified in scripts/00_spike.sql
// probe 2e: hinted vector top-k over-fetch inside, spatial post-filter outside).

export async function ensureSession(id: string | undefined, city?: string) {
  if (id) {
    const { rows } = await db.query("SELECT id FROM sessions WHERE id = $1", [id]);
    if (rows.length > 0) return id;
    await db.query(
      "INSERT INTO sessions (id, city) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
      [id, city ?? null],
    );
    return id;
  }
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO sessions (city) VALUES ($1) RETURNING id",
    [city ?? null],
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
};

export async function writeMemory(
  sessionId: string,
  m: { kind: string; text: string; lon?: number; lat?: number },
): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  const vec = await embed(m.text);
  if (!vec) return { ok: false, reason: "embedding service unavailable (Ollama down?)" };
  const spatial = Number.isFinite(m.lon) && Number.isFinite(m.lat);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO memories (session_id, kind, text, embedding, geog, h3_8)
     VALUES ($1, $2, $3, $4::VECTOR(${EMBEDDING_DIM}), ${spatial ? "$5::GEOGRAPHY, $6" : "NULL, NULL"})
     RETURNING id`,
    spatial
      ? [
          sessionId, m.kind, m.text, toVectorLiteral(vec),
          `SRID=4326;POINT(${m.lon} ${m.lat})`,
          BigInt("0x" + latLngToCell(m.lat!, m.lon!, 8)).toString(),
        ]
      : [sessionId, m.kind, m.text, toVectorLiteral(vec)],
  );
  return { ok: true, id: rows[0].id };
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
      `SELECT id, kind, text, h3_8, created_at,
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
    `SELECT id, kind, text, h3_8, created_at, dist,
            ST_X(geog::GEOMETRY) AS lon, ST_Y(geog::GEOMETRY) AS lat
     FROM (
       SELECT id, kind, text, h3_8, created_at, geog,
              embedding <=> '${lit}'::VECTOR(${EMBEDDING_DIM}) AS dist
       FROM memories@memories_vec
       WHERE session_id IN (${idList})
       ORDER BY embedding <=> '${lit}'::VECTOR(${EMBEDDING_DIM})
       LIMIT $1
     ) sub
     ${spatial ? "WHERE geog IS NULL OR ST_DWithin(geog, $2::GEOGRAPHY, $3)" : ""}
     ORDER BY dist ASC LIMIT $${spatial ? 4 : 2}`,
    spatial
      ? [k * 4, `SRID=4326;POINT(${opts.lon} ${opts.lat})`, radius, k]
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
