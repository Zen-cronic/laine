import { gzipSync } from "node:zlib";
import type { UIMessageStreamWriter } from "ai";
import type { FeatureCollection } from "geojson";
import type { LayerId, MapLayerData, RegenUIMessage } from "../ai/types";
import { db } from "./db";

// Single choke point for every map layer emission.
// Byte-measured, never row-count-guessed: <=256 KiB streams inline;
// anything bigger is gzipped into the TTL'd layers table and streamed as a
// handle the browser fetches directly. The model never sees any of this — tools
// return {rowCount} only.
const INLINE_BUDGET = 256 * 1024;

export type Writer = UIMessageStreamWriter<RegenUIMessage>;

export function emitLoading(writer: Writer, layer: LayerId, label: string) {
  writer.write({
    type: "data-map",
    id: layer,
    data: {
      layer,
      label,
      rev: crypto.randomUUID(),
      rowCount: 0,
      status: "loading",
    },
  });
}

export async function emitLayer(
  writer: Writer,
  opts: {
    layer: LayerId;
    label: string;
    geojson: FeatureCollection;
    rowCount: number;
    bbox?: [number, number, number, number];
    sessionId?: string;
    scale?: MapLayerData["scale"];
  },
) {
  const { layer, label, geojson, rowCount, bbox, sessionId, scale } = opts;
  const text = JSON.stringify(geojson);
  const bytes = Buffer.byteLength(text);
  const base = {
    layer,
    label,
    rev: crypto.randomUUID(),
    rowCount,
    bbox,
    scale,
    status: "ready" as const,
  };

  if (bytes <= INLINE_BUDGET) {
    writer.write({
      type: "data-map",
      id: layer,
      data: { ...base, kind: "inline", geojson },
    });
    return { rowCount, bytes, kind: "inline" as const };
  }

  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO layers (session_id, layer_id, body_gz) VALUES ($1, $2, $3) RETURNING id",
    [sessionId ?? null, layer, gzipSync(text)],
  );
  writer.write({
    type: "data-map",
    id: layer,
    data: { ...base, kind: "handle", handle: rows[0].id },
  });
  return { rowCount, bytes, kind: "handle" as const };
}
