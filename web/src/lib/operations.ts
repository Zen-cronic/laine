import type { FeatureCollection } from "geojson";

export type RiskSummary = {
  eventId: string;
  roadway: string;
  direction: string | null;
  description: string | null;
  slaHours: number | null;
};

export type ShipmentSummary = {
  id: string;
  carrier: string | null;
  commodity: string | null;
  status: string;
  valueCad: number | null;
  slaAt: string | null;
  note: string | null;
  lon: number;
  lat: number;
  origin: string | null;
  originLon: number | null;
  originLat: number | null;
  destination: string | null;
  destinationLon: number | null;
  destinationLat: number | null;
  risk: RiskSummary | null;
};

export type FacilitySummary = {
  id: string;
  name: string | null;
  category: string;
  lon: number;
  lat: number;
  docks: number;
  activeBookings: number;
};

export type BookingSummary = {
  id: string;
  carrier: string;
  facility: string | null;
  dock: string;
  windowStart: string;
  windowEnd: string;
  status: string;
};

export type MemorySummary = {
  id: string;
  kind: string;
  text: string;
  createdAt: string;
  facility: string | null;
  lon: number | null;
  lat: number | null;
  // Personal until an approved decision promotes it; institutional after.
  scope: "personal" | "institutional";
  operator: string | null;   // who taught it
  promotedBy: string | null; // the decision that made it institutional
};

export type DecisionSummary = {
  id: string;
  kind: string;
  summary: string;
  evidence: Record<string, unknown>;
  approvedBy: string | null;
  createdAt: string;
  bookingId: string | null;
};

export type RoadEventSummary = {
  id: string;
  kind: string;
  roadway: string | null;
  direction: string | null;
  description: string | null;
  closure: boolean;
  lanesAffected: string | null;
  fetchedAt: string;
  lon: number;
  lat: number;
};

// What the running system is ACTUALLY using, read from the live provider
// switches rather than written by hand. The hero strip renders this, so the
// stack named on screen can never drift from the stack in use — and a mocked
// provider is reported as mocked instead of being quietly credited.
export type StackEntry = { label: string; detail: string; live: boolean };

export type OperationsSnapshot = {
  capturedAt: string;
  liveFetchedAt: string | null;
  stack: StackEntry[];
  stats: {
    memories: number;
    institutionalMemories: number;
    personalMemories: number;
    bookings: number;
    decisions: number;
    facilities: number;
    roadEvents: number;
  };
  shipments: ShipmentSummary[];
  facilities: FacilitySummary[];
  bookings: BookingSummary[];
  memories: MemorySummary[];
  decisions: DecisionSummary[];
  roadEvents: RoadEventSummary[];
  exposure: FeatureCollection;
};

export function formatCad(value: number | null, compact = false) {
  if (value == null) return "Not declared";
  return new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency: "CAD",
    maximumFractionDigits: 0,
    notation: compact ? "compact" : "standard",
  }).format(value);
}

export function formatClock(value: string | null) {
  if (!value) return "Unavailable";
  return new Intl.DateTimeFormat("en-CA", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Toronto",
    timeZoneName: "short",
  }).format(new Date(value));
}

export function formatRelative(value: string | null) {
  if (!value) return "not yet synced";
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60_000);
  if (minutes <= 0) return "just now";
  if (minutes === 1) return "1 min ago";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return `${hours}h ago`;
}

export function formatSla(value: string | null) {
  if (!value) return "No SLA";
  const minutes = Math.round((new Date(value).getTime() - Date.now()) / 60_000);
  if (minutes <= 0) return "SLA due";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
}
