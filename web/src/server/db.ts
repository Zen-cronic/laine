import { Pool } from "pg";

// node-pg returns INT8 as string — cell ids stay strings in TS (lossless,
// verified in scripts/00_spike.sql probe 4).
const globalForPg = globalThis as unknown as { pgPool?: Pool };

export const db = (globalForPg.pgPool ??= new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://root@localhost:26257/regen?sslmode=disable",
  max: 5,
}));
