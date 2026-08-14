import type { PoolClient } from "pg";
import { db } from "./db";

// The clearance interlock. A clearance covers a set of isolation points (asset
// ids). Granting is one SERIALIZABLE transaction: probe for conflicts, insert
// the clearance + its points + the sealed decision, commit. Two concurrent
// grants over overlapping points are textbook write skew — each probe sees
// nothing, each insert would violate the invariant. CockroachDB's serializable
// isolation makes the loser's commit fail with SQLSTATE 40001; the retry then
// SEES the winner's rows and returns a clean business refusal.
//
// Deliberately NO SELECT FOR UPDATE: pessimistic locking would serialize the
// race invisibly (blocking). Optimistic execution makes the isolation engine's
// intervention observable — which is the point of the demo and the safety
// argument: the refusal comes from the database, not from application luck.

export type GrantRequest = {
  city: string;
  crew: string;
  assetIds: string[];
  startsAt: Date;
  endsAt: Date;
  sessionId?: string;
  decision: { summary: string; evidence: Record<string, unknown>; approvedBy?: string };
};

export type GrantEvent = {
  at: string; // ISO timestamp
  crew: string;
  step:
    | "begin"
    | "probe-clear"
    | "conflict-found"
    | "inserted"
    | "committed"
    | "retry-40001"
    | "refused";
  detail?: string;
};

export type GrantResult =
  | { granted: true; clearanceId: string; events: GrantEvent[] }
  | { granted: false; conflictingCrew: string | null; events: GrantEvent[] };

const MAX_RETRIES = 3;

export async function grantClearance(
  req: GrantRequest,
  opts: {
    client?: PoolClient; // dedicated client = dedicated CRDB session (the race needs two)
    onEvent?: (e: GrantEvent) => void;
    // Test/demo hook: awaited after the probe, before the inserts — lets a race
    // harness hold both transactions past the conflict check simultaneously.
    afterProbe?: () => Promise<void>;
  } = {},
): Promise<GrantResult> {
  const client = opts.client ?? (await db.connect());
  const ownClient = !opts.client;
  const events: GrantEvent[] = [];
  const emit = (step: GrantEvent["step"], detail?: string) => {
    const e = { at: new Date().toISOString(), crew: req.crew, step, detail };
    events.push(e);
    opts.onEvent?.(e);
  };

  try {
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
        emit("begin", attempt > 1 ? `attempt ${attempt}` : undefined);

        const { rows: conflicts } = await client.query<{ crew: string }>(
          `SELECT DISTINCT c.crew
           FROM clearance_points cp
           JOIN clearances c ON c.id = cp.clearance_id
           WHERE cp.asset_id = ANY($1::UUID[])
             AND c.status = 'active'
             AND c.starts_at < $3 AND c.ends_at > $2`,
          [req.assetIds, req.startsAt, req.endsAt],
        );

        if (conflicts.length > 0) {
          await client.query("ROLLBACK");
          emit("refused", `isolation points held by ${conflicts[0].crew}`);
          return { granted: false, conflictingCrew: conflicts[0].crew, events };
        }
        emit("probe-clear", `${req.assetIds.length} isolation points free`);

        await opts.afterProbe?.();

        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO clearances (city, crew, starts_at, ends_at, session_id)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [req.city, req.crew, req.startsAt, req.endsAt, req.sessionId ?? null],
        );
        const clearanceId = rows[0].id;
        await client.query(
          `INSERT INTO clearance_points (asset_id, clearance_id)
           SELECT unnest($1::UUID[]), $2`,
          [req.assetIds, clearanceId],
        );
        // Seal the decision in the SAME transaction: a clearance can never
        // exist without its evidence, nor a decision without its clearance.
        await client.query(
          `INSERT INTO decisions (session_id, kind, summary, evidence, clearance_id, approved_by)
           VALUES ($1, 'clearance', $2, $3, $4, $5)`,
          [
            req.sessionId ?? null,
            req.decision.summary,
            JSON.stringify(req.decision.evidence),
            clearanceId,
            req.decision.approvedBy ?? null,
          ],
        );
        emit("inserted", `clearance ${clearanceId.slice(0, 8)}`);

        await client.query("COMMIT");
        emit("committed");
        return { granted: true, clearanceId, events };
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        const pgErr = err as { code?: string; message?: string };
        if (pgErr.code === "40001" && attempt < MAX_RETRIES) {
          emit("retry-40001", pgErr.message?.slice(0, 120));
          continue; // fresh probe next attempt will SEE the winner's committed rows
        }
        throw err;
      }
    }
    throw new Error("unreachable: retry loop exhausted without return");
  } finally {
    if (ownClient) (client as PoolClient).release();
  }
}

// Expand a clearance request to its isolation points: the named asset plus
// connected/nearby conductors within radiusM (the physical span a ground
// switch isolates). Server-side; the model never supplies asset ids.
export async function isolationPointsFor(
  city: string,
  assetId: string,
  radiusM = 150,
): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT b.id
     FROM assets a
     JOIN assets b ON b.city = a.city
       AND ST_DWithin(b.geog, a.geog, $3)
       AND b.class IN ('substation','power_line','cable','transformer','switch')
     WHERE a.id = $1 AND a.city = $2`,
    [assetId, city, radiusM],
  );
  return rows.map((r) => r.id);
}
