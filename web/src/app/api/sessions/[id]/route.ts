import { loadMessages } from "../../../../server/memory";

// Session restore: the client fetches the durable transcript on mount. The
// data-map parts inside it repaint the map with zero tool re-runs.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const messages = await loadMessages(id);
  return Response.json({ messages });
}
