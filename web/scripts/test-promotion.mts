// Institutional memory is what survived a human approval.
//
// Proves the whole mechanic against a live CockroachDB:
//   1. what one operator teaches is invisible to another operator
//   2. an approved decision promotes exactly the memories it CITED
//   3. the other operator then recalls it, attributed to whoever taught it
//   4. a decision that ROLLS BACK promotes nothing — the organization never
//      believes something no human signed off on
//   5. a memory cannot be promoted twice, however many decisions cite it
//
// Run: pnpm exec tsx scripts/test-promotion.mts
import { db } from "../src/server/db";
import { ensureSession, promoteMemories, recallMemories, writeMemory } from "../src/server/memory";

const ORG = "00000000-0000-4000-8000-000000000001"; // toronto, must match seed-lanes.mts
const FACT = "DC Markham dock 3 floods after heavy rain — send high-cubes to dock 1 instead.";
const AT = { lon: -79.3542, lat: 43.856 };

let failed = 0;
const check = (label: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? " — " + detail : ""}`);
  if (!ok) failed++;
};

// Two operators, two sessions, one organization.
const sessionA = await ensureSession(undefined, { city: "toronto", operator: "Dispatcher A" });
const sessionB = await ensureSession(undefined, { city: "toronto", operator: "Dispatcher B" });

// 1. A teaches the agent something. It is personal.
const written = await writeMemory(sessionA, {
  kind: "site_note", text: FACT, ...AT, operator: "Dispatcher A",
});
if (!written.ok) throw new Error(`embed failed: ${written.reason}`);

const seesIt = async (session: string) => {
  const { memories } = await recallMemories([session, ORG], "dock flooding at Markham after rain", {
    ...AT, radiusM: 20000, k: 8,
  });
  return memories.find((m) => m.text === FACT);
};

check("A recalls their own memory", Boolean(await seesIt(sessionA)));
check("B CANNOT see A's personal memory", !(await seesIt(sessionB)));

// 4. A decision that rolls back must promote nothing. Run this BEFORE the
//    successful promotion, so a leak here cannot be masked by a later success.
{
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO decisions (session_id, kind, summary, evidence)
       VALUES ($1, 'reroute', 'ABORTED decision', '{}'::JSONB) RETURNING id`,
      [sessionA],
    );
    await promoteMemories(client, {
      memoryIds: [written.id], orgSessionId: ORG, decisionId: rows[0].id, operator: "Dispatcher A",
    });
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
  check("rolled-back decision promotes nothing", !(await seesIt(sessionB)));
}

// 2 + 3. An approved decision promotes the memories it cited, atomically.
let decisionId = "";
{
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO decisions (session_id, kind, summary, evidence, approved_by)
       VALUES ($1, 'reroute', 'Approved reroute citing the flooding note',
               $2::JSONB, 'operator') RETURNING id`,
      [sessionA, JSON.stringify({ memory_ids: [written.id] })],
    );
    decisionId = rows[0].id;
    const promoted = await promoteMemories(client, {
      memoryIds: [written.id], orgSessionId: ORG, decisionId, operator: "Dispatcher A",
    });
    await client.query("COMMIT");
    check("approval promoted exactly one memory", promoted.length === 1);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const bSees = await seesIt(sessionB);
check("B — a FRESH session — now recalls it", Boolean(bSees));
check(
  "it carries attribution",
  bSees?.operator === "Dispatcher A" && Boolean(bSees?.promoted_by),
  bSees ? `taught by ${bSees.operator}, sealed by ${String(bSees.promoted_by).slice(0, 8)}` : "not recalled",
);
check("promotion is institutional, not a copy into B's session", bSees?.session_id === ORG);

// 5. A second decision citing the same memory must not promote it again.
{
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO decisions (session_id, kind, summary, evidence, approved_by)
       VALUES ($1, 'reroute', 'Second approval citing the same note', '{}'::JSONB, 'operator')
       RETURNING id`,
      [sessionA],
    );
    const again = await promoteMemories(client, {
      memoryIds: [written.id], orgSessionId: ORG, decisionId: rows[0].id, operator: "Dispatcher A",
    });
    await client.query("COMMIT");
    check("a memory is promoted at most once", again.length === 0);
  } finally {
    client.release();
  }
}

const { rows: dupes } = await db.query<{ n: string }>(
  "SELECT count(*)::INT8 AS n FROM memories WHERE source_id = $1",
  [written.id],
);
check("exactly one institutional copy exists", Number(dupes[0].n) === 1, `found ${dupes[0].n}`);

// cleanup — leave the org pool as we found it
await db.query("DELETE FROM memories WHERE source_id = $1", [written.id]);
await db.query("DELETE FROM memories WHERE id = $1", [written.id]);
await db.query("DELETE FROM decisions WHERE session_id = ANY($1::UUID[])", [[sessionA, sessionB]]);
await db.query("DELETE FROM sessions WHERE id = ANY($1::UUID[])", [[sessionA, sessionB]]);
await db.end();

console.log(failed === 0 ? "\nall promotion checks passed" : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
