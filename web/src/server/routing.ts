import type { Feature, LineString } from "geojson";

// Truck-costed routing via the local Valhalla instance (OSM extracts). This is
// what turns a reroute from a status change into an actual answer: which way,
// and what time to tell the receiving DC.
const VALHALLA_URL = process.env.VALHALLA_URL ?? "http://localhost:8002";

export type TruckRoute = {
  distanceKm: number;
  durationMin: number;
  geometry: Feature<LineString>;
};

// Valhalla encodes route shape as a polyline with 6 decimal places of precision
// (the /route default), NOT the 5 used by Google's original format.
function decodePolyline6(encoded: string): [number, number][] {
  const coords: [number, number][] = [];
  let index = 0, lat = 0, lon = 0;
  while (index < encoded.length) {
    for (const which of ["lat", "lon"] as const) {
      let shift = 0, result = 0, byte: number;
      do {
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === "lat") lat += delta;
      else lon += delta;
    }
    coords.push([lon / 1e6, lat / 1e6]);
  }
  return coords;
}

// Valhalla snaps an exclude_location to the nearest graph edge. When a closure
// sits beside the road rather than on the carriageway the route uses — an
// express lane next to a collector, a service road, the far side of a divided
// highway — it snaps to an edge the route never touches and the exclusion is
// silently a no-op: same distance, same time, same shape. Measured 2026-08-18
// on a live Pickering closure: 34.983 km / 24.0 min both with and without it.
//
// Snapping the avoid point onto the route's OWN geometry first makes the
// exclusion bite, so the detour is a real detour instead of the same road with
// the same ETA. Returns the nearest vertex on the line to the given point.
export function snapToRoute(
  route: TruckRoute,
  point: { lon: number; lat: number },
): { lon: number; lat: number } | null {
  const coords = route.geometry.geometry.coordinates;
  if (coords.length === 0) return null;
  // Equirectangular approximation — fine at city scale and far cheaper than
  // haversine for a per-vertex scan.
  const kx = Math.cos((point.lat * Math.PI) / 180);
  let best = null as { lon: number; lat: number } | null;
  let bestD = Infinity;
  for (const [lon, lat] of coords) {
    const dx = (lon - point.lon) * kx;
    const dy = lat - point.lat;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = { lon, lat }; }
  }
  return best;
}

// A truck route from A to B, optionally forced to avoid a set of points — the
// live closures the shipment is exposed to. Valhalla's exclude_locations makes
// the router treat those spots as impassable, so the returned path is a genuine
// detour rather than the same road with a longer ETA bolted on.
export async function truckRoute(
  from: { lon: number; lat: number },
  to: { lon: number; lat: number },
  opts: { avoid?: { lon: number; lat: number }[] } = {},
): Promise<TruckRoute | null> {
  try {
    const res = await fetch(`${VALHALLA_URL}/route`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        locations: [
          { lat: from.lat, lon: from.lon },
          { lat: to.lat, lon: to.lon },
        ],
        costing: "truck",
        // Defaults are a 4-axle tractor-trailer; stated explicitly so the ETA is
        // a truck's ETA and not a car's.
        costing_options: { truck: { height: 4.11, width: 2.6, length: 21.64, weight: 36.29 } },
        ...(opts.avoid?.length
          ? { exclude_locations: opts.avoid.map((p) => ({ lat: p.lat, lon: p.lon })) }
          : {}),
        directions_options: { units: "kilometers" },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      trip?: {
        summary?: { length?: number; time?: number };
        legs?: { shape?: string }[];
      };
    };
    const summary = json.trip?.summary;
    const shape = json.trip?.legs?.map((l) => l.shape ?? "").join("") ?? "";
    if (!summary || typeof summary.length !== "number" || typeof summary.time !== "number") return null;
    const coords = shape ? decodePolyline6(shape) : [];
    if (coords.length < 2) return null;
    return {
      distanceKm: Math.round(summary.length * 10) / 10,
      durationMin: Math.round(summary.time / 60),
      geometry: {
        type: "Feature",
        geometry: { type: "LineString", coordinates: coords },
        properties: { kind: "reroute" },
      },
    };
  } catch {
    // Routing is an enrichment, never a gate: the caller degrades honestly
    // rather than inventing a path or an ETA.
    return null;
  }
}
