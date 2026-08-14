import { gunzipSync } from "node:zlib";
import { db } from "../../../../server/db";

// Oversized layers stream as handles; the browser fetches the GeoJSON here.
// The created_at guard is load-bearing: row-level TTL only hides rows when the
// reaper cron fires, so expired-but-unreaped rows must be filtered out.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { rows } = await db.query<{ body_gz: Buffer }>(
    "SELECT body_gz FROM layers WHERE id = $1 AND created_at > now() - '1 hour'::INTERVAL",
    [id],
  );
  if (rows.length === 0) return new Response("layer expired", { status: 404 });
  return new Response(new Uint8Array(gunzipSync(rows[0].body_gz)), {
    headers: {
      "content-type": "application/json",
      "cache-control": "private, max-age=3600",
    },
  });
}
