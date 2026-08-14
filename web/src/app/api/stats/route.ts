import { db } from "../../../server/db";

// Live counts for the diegetic rail: the memory layer, visibly at work.
export async function GET() {
  const { rows } = await db.query<{ memories: string; bookings: string; decisions: string }>(
    `SELECT (SELECT count(*) FROM memories)::INT8   AS memories,
            (SELECT count(*) FROM dock_bookings WHERE status = 'active')::INT8 AS bookings,
            (SELECT count(*) FROM decisions)::INT8  AS decisions`,
  );
  return Response.json({
    memories: Number(rows[0].memories),
    bookings: Number(rows[0].bookings),
    decisions: Number(rows[0].decisions),
  });
}
