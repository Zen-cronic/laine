// Integration test for the geo-semantic memory layer against live CRDB + Ollama.
// Run: pnpm exec tsx scripts/test-memory.mts
import { ensureSession, recallMemories, writeMemory, memoriesGeoJSON } from "../src/server/memory";
import { db } from "../src/server/db";

const session = await ensureSession(undefined, { city: "berlin" });
console.log("session:", session);

// Kreuzberg-ish and Pankow-ish points, plus one non-spatial preference.
const writes = await Promise.all([
  writeMemory(session, {
    kind: "constraint",
    text: "Budget caps at 2400 EUR/month rent — Kreuzberg prices are the ceiling",
    lon: 13.4034, lat: 52.4977,
  }),
  writeMemory(session, {
    kind: "site_note",
    text: "The corner unit near the canal has great morning foot traffic",
    lon: 13.4312, lat: 52.4938,
  }),
  writeMemory(session, {
    kind: "site_note",
    text: "Pankow location felt dead on weekends, avoid",
    lon: 13.4021, lat: 52.5693,
  }),
  writeMemory(session, {
    kind: "preference",
    text: "User wants ground-floor retail with outdoor seating potential",
  }),
]);
console.log("writes:", writes);

// Semantic recall bounded to 3km around Kreuzberg: must find budget + canal
// notes, must NOT find Pankow (8km away); non-spatial preference rides along.
const near = await recallMemories(session, "what were the budget constraints?", {
  lon: 13.41, lat: 52.5, radiusM: 3000,
});
console.log("\nrecall near Kreuzberg (3km), query=budget:");
for (const m of near.memories) console.log(` [${m.kind}] d=${m.dist?.toFixed(3)} ${m.text.slice(0, 60)}`);
console.log("mode:", near.mode);

const pankowLeak = near.memories.some((m) => m.text.includes("Pankow"));
console.log("Pankow excluded by spatial bound:", !pankowLeak ? "PASS" : "FAIL");

const global = await recallMemories(session, "outdoor seating");
console.log("\nglobal recall, query=outdoor seating:");
for (const m of global.memories) console.log(` [${m.kind}] d=${m.dist?.toFixed(3)} ${m.text.slice(0, 60)}`);
const prefFirst = global.memories[0]?.text.includes("outdoor seating");
console.log("preference ranked first:", prefFirst ? "PASS" : "FAIL");

const layer = await memoriesGeoJSON(session);
console.log("\nmemories layer features:", layer.count, "(expect 3 spatial)");

// EXPLAIN: prove the vector index is load-bearing on the recall path.
const { rows } = await db.query(
  `EXPLAIN SELECT id FROM (
     SELECT id, geog, embedding <=> '[${Array(768).fill(0.01).join(",")}]'::VECTOR(768) AS dist
     FROM memories@memories_vec WHERE session_id = $1
     ORDER BY embedding <=> '[${Array(768).fill(0.01).join(",")}]'::VECTOR(768) LIMIT 24
   ) sub ORDER BY dist LIMIT 6`,
  [session],
);
const plan = rows.map((r: Record<string, string>) => Object.values(r)[0]).join("\n");
console.log("\nvector search in plan:", plan.includes("vector search") ? "PASS" : "FAIL");

// cleanup
await db.query("DELETE FROM memories WHERE session_id = $1", [session]);
await db.query("DELETE FROM sessions WHERE id = $1", [session]);
await db.end();
