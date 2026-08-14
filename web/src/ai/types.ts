import type { UIMessage } from "ai";
import type { FeatureCollection } from "geojson";

export type LayerId =
  | "assets"
  | "outages"
  | "impact"
  | "crews"
  | "catchment"
  | "memories"
  | "clearances";

// One map layer emission. The data part id IS the layer id, so rewriting a layer
// updates the part in place (AI SDK reconciliation) — the whole "map builds
// itself" mechanic. `rev` is a fresh UUID per emission: the client paints only
// when rev changes (row counts repeat; revs never do).
export type MapLayerData = {
  layer: LayerId;
  label: string;
  rev: string;
  rowCount: number;
  bbox?: [number, number, number, number]; // lon/lat: [xmin, ymin, xmax, ymax]
  status: "loading" | "ready";
  kind?: "inline" | "handle";
  geojson?: FeatureCollection;
  handle?: string; // layers table UUID; browser fetches /api/layers/[handle]
  // p95 scalars the server normalized with, for client-side re-derivation later
  scale?: { popP95: number; supP95: number };
};

// One-shot UI commands the agent can issue (id = fresh UUID per command).
export type UiCommand =
  | { action: "setLayer"; layer: LayerId; visible: boolean }
  | { action: "focusAsset"; lon: number; lat: number; label: string }
  | { action: "highlightExtreme"; which: "best" | "worst" };

// The Interlock Race: lifecycle events from two genuinely concurrent grant
// transactions, streamed under the stable part id "race" (grows in place).
export type RaceData = {
  status: "running" | "done";
  events: { at: string; crew: string; step: string; detail?: string }[];
  outcome?: { winner: string; refused: string };
};

// A dispatch proposal awaiting HITL approval (one-shot id per proposal).
export type ApprovalData = {
  proposalId: string;
  crew: string;
  clusterLabel: string;
  outageCount: number;
  driveMinutes: number | null;
  citedMemories: { kind: string; text: string }[];
};

// Category momentum from OSM edit history (ohsome). Stable part id "trend".
export type TrendData = {
  city: string;
  category: string;
  months: { month: string; count: number }[];
  first: number;
  last: number;
  pctChange: number;
  verdict: "rising" | "flat" | "saturating";
};

export type RegenUIMessage = UIMessage<
  never,
  {
    map: MapLayerData;
    ui: UiCommand;
    trend: TrendData;
    race: RaceData;
    approval: ApprovalData;
  }
>;
