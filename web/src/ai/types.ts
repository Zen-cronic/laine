import type { UIMessage } from "ai";
import type { FeatureCollection } from "geojson";

export type LayerId =
  | "routes"
  | "facilities"
  | "shipments"
  | "roadEvents"
  | "exposure"
  | "carriers"
  | "reach"
  | "memories"
  | "bookings";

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
  | { action: "focusFacility"; lon: number; lat: number; label: string }
  | { action: "highlightExtreme"; which: "best" | "worst" };

// The Slot Race: lifecycle events from two genuinely concurrent booking
// transactions, streamed under the stable part id "race" (grows in place).
export type RaceData = {
  status: "running" | "done";
  events: { at: string; actor: string; step: string; detail?: string }[];
  outcome?: { winner: string; refused: string };
};

// A reroute proposal awaiting HITL approval (one-shot id per proposal).
export type ApprovalData = {
  proposalId: string;
  carrier: string;
  subject: string; // e.g. "pharmaceuticals → DC Markham"
  detail: string; // the proposed action in one sentence
  citedMemories: { kind: string; text: string }[];
  citedEvents: { roadway: string; description: string }[];
};

export type RegenUIMessage = UIMessage<
  never,
  {
    map: MapLayerData;
    ui: UiCommand;
    race: RaceData;
    approval: ApprovalData;
  }
>;
