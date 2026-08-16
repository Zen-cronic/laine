import { Pool } from "pg";

// node-pg returns INT8 as string — cell ids stay strings in TS (lossless,
// verified in scripts/00_spike.sql probe 4).
const globalForPg = globalThis as unknown as { pgPool?: Pool };

export const db = (globalForPg.pgPool ??= new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://root@localhost:26257/lane?sslmode=disable",
  max: 5,
  // Pool guardrails per the cockroachdb-skills "designing-application-transactions"
  // guidance: bound how long a caller waits for a connection, how long an idle
  // connection lingers, and recycle connections so a stuck one cannot be held
  // for the life of the process.
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 600_000,
  maxLifetimeSeconds: 1800,
  // Statement timeout is set per-connection: a runaway query on the agent's path
  // fails loudly instead of pinning one of only five connections.
  options: "-c statement_timeout=15000",
}));
