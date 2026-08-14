import { db } from "../../../server/db";

// Live counts for the diegetic rail: the memory layer, visibly at work.
export async function GET() {
  const { rows } = await db.query<{ memories: string; clearances: string; decisions: string }>(
    `SELECT (SELECT count(*) FROM memories)::INT8   AS memories,
            (SELECT count(*) FROM clearances WHERE status = 'active')::INT8 AS clearances,
            (SELECT count(*) FROM decisions)::INT8  AS decisions`,
  );
  return Response.json({
    memories: Number(rows[0].memories),
    clearances: Number(rows[0].clearances),
    decisions: Number(rows[0].decisions),
  });
}
