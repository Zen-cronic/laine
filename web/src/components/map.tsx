"use client";

import { useEffect, useRef } from "react";
// maplibre-gl is pinned to v5: v6.3.0 loads the style JSON but silently never
// requests vector tiles (no error event, no failed request) — verified against
// an isolated CDN page 2026-08-12.
import { Map as MLMap, Marker, Popup, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Feature, FeatureCollection, Point, Polygon } from "geojson";
import type { LayerId } from "../ai/types";

// Keyless CARTO basemaps. The surrounding control tower owns theme state;
// switching themes reconstructs the map so labels and road contrast stay useful.
const STYLES = {
  light: "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json",
  dark: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
} as const;

const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };

export type MapApi = {
  paint: (layer: LayerId, geojson: FeatureCollection) => void;
  flyToBbox: (bbox: [number, number, number, number]) => void;
  setVisible: (layer: LayerId, visible: boolean) => void;
  focusPoint: (lon: number, lat: number, label: string) => void;
  highlightExtreme: (which: "best" | "worst") => void;
};

// Reveal choreography: every animation advances on a real per-feature property
// (idx = feed order for road events, dist = rank for exposure cells) — never a
// timer alone, so the reveal always depicts real structure in the data.
function animateReveal(
  map: MLMap,
  layerId: string,
  prop: string,
  key: string,
  total: number,
  target: number,
  durationMs: number,
) {
  const start = performance.now();
  const tick = () => {
    if (!map.getLayer(layerId)) return;
    const t = (performance.now() - start) / durationMs;
    if (t >= 1) {
      map.setPaintProperty(layerId, prop, target);
      return;
    }
    map.setPaintProperty(layerId, prop, [
      "case",
      ["<=", ["coalesce", ["get", key], 0], t * total],
      target,
      0,
    ]);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// Sub-layers rendered from each logical source, in FIXED z-order (bottom→top).
const SUBLAYERS: Record<string, string[]> = {
  routes: ["routes"],
  exposure: ["exposure", "exposure-line"],
  reach: ["reach-fill", "reach"],
  facilities: ["facilities-point", "facilities-dc"],
  roadEvents: ["roadEvents"],
  bookings: ["bookings"],
  memories: ["memories"],
  shipments: ["shipments"],
};

export default function MapView({
  apiRef,
  center,
  theme = "dark",
  onApiReady,
}: {
  apiRef: React.MutableRefObject<MapApi | null>;
  center: { lon: number; lat: number };
  theme?: "light" | "dark";
  onApiReady?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const readyRef = useRef(false);
  // Paints that arrive before style load are parked here and replayed on load.
  const pendingRef = useRef(new globalThis.Map<LayerId, FeatureCollection>());
  // Latest geojson per layer — powers highlightExtreme lookups.
  const dataRef = useRef(new globalThis.Map<LayerId, FeatureCollection>());
  const markersRef = useRef<Marker[]>([]); // carrier depot markers (DOM)

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new MLMap({
      container: containerRef.current,
      style: STYLES[theme],
      center: [center.lon, center.lat],
      zoom: 9.6,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    if (process.env.NODE_ENV !== "production") {
      (window as unknown as { __map?: MLMap }).__map = map;
    }

    // style.load fires when the style JSON is parsed — early enough for
    // addSource/addLayer. (map.on("load") waits for the first full tile render,
    // which stalls layer setup on slow/software GL.)
    map.once("style.load", () => {
      const sources: LayerId[] = [
        "routes", "exposure", "reach", "facilities", "roadEvents", "bookings", "memories", "shipments",
      ];
      for (const s of sources) map.addSource(s, { type: "geojson", data: EMPTY });
      map.addSource("highlight", { type: "geojson", data: EMPTY });

      map.addLayer({
        id: "routes",
        source: "routes",
        type: "line",
        paint: {
          "line-color": ["case", ["get", "risk"], "#f5a524", "#60a5fa"],
          "line-width": ["case", ["get", "risk"], 3, 1.6],
          "line-opacity": ["case", ["get", "risk"], 0.9, 0.45],
          "line-dasharray": [1, 1.4],
        },
      });

      map.addLayer({
        id: "exposure",
        source: "exposure",
        type: "fill",
        paint: {
          "fill-opacity": 0.6,
          "fill-color": [
            "interpolate", ["linear"], ["coalesce", ["get", "shipments"], 0],
            0, "rgba(255,255,255,0)",
            1, "rgba(244,63,94,0.25)",
            2, "rgba(225,29,72,0.42)",
            4, "rgba(190,18,60,0.6)",
          ],
        },
      });
      map.addLayer({
        id: "exposure-line",
        source: "exposure",
        type: "line",
        paint: { "line-color": "rgba(190,18,60,0.4)", "line-width": 0.6 },
      });
      map.addLayer({
        id: "reach-fill",
        source: "reach",
        type: "fill",
        paint: { "fill-color": "rgba(13,148,136,0.08)" },
      });
      map.addLayer({
        id: "reach",
        source: "reach",
        type: "line",
        paint: { "line-color": "#0d9488", "line-width": 1.6, "line-opacity": 0.8 },
      });
      map.addLayer({
        id: "facilities-point",
        source: "facilities",
        type: "circle",
        filter: ["!", ["get", "demo"]],
        paint: {
          "circle-radius": 2.4,
          "circle-color": "rgba(71,85,105,0.55)",
        },
      });
      map.addLayer({
        id: "facilities-dc",
        source: "facilities",
        type: "circle",
        filter: ["get", "demo"],
        paint: {
          "circle-radius": 8,
          "circle-color": "#4f46e5",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });
      map.addLayer({
        id: "roadEvents",
        source: "roadEvents",
        type: "circle",
        paint: {
          "circle-radius": [
            "case",
            ["get", "closure"], 5.5,
            ["==", ["get", "kind"], "roadwork"], 4,
            3.4,
          ],
          "circle-color": [
            "case",
            ["get", "closure"], "#dc2626",
            ["==", ["get", "kind"], "roadwork"], "#f59e0b",
            ["==", ["get", "kind"], "truck_rest_area"], "#0d9488",
            ["==", ["get", "kind"], "inspection_station"], "#7c3aed",
            "#94a3b8",
          ],
          "circle-opacity": 0.85,
          "circle-stroke-color": "rgba(255,255,255,0.9)",
          "circle-stroke-width": 1,
        },
      });
      map.addLayer({
        id: "bookings",
        source: "bookings",
        type: "circle",
        paint: {
          "circle-radius": 13,
          "circle-color": "rgba(0,0,0,0)",
          "circle-stroke-color": "#ca8a04",
          "circle-stroke-width": 2.5,
        },
      });
      map.addLayer({
        id: "memories",
        source: "memories",
        type: "circle",
        paint: {
          "circle-radius": 9,
          "circle-color": "rgba(0,0,0,0)",
          "circle-stroke-color": "#b45309",
          "circle-stroke-width": 2,
        },
      });
      map.addLayer({
        id: "shipments",
        source: "shipments",
        type: "circle",
        paint: {
          "circle-radius": ["case", ["==", ["get", "status"], "rerouted"], 5, 5.5],
          "circle-color": [
            "case",
            ["==", ["get", "status"], "rerouted"], "#16a34a",
            "#2563eb",
          ],
          "circle-opacity": 0.95,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.5,
        },
      });
      map.addLayer({
        id: "highlight",
        source: "highlight",
        type: "line",
        paint: { "line-color": "#be123c", "line-width": 2.5 },
      });

      // Hover provenance popups.
      const popup = new Popup({ closeButton: false, closeOnClick: false, maxWidth: "260px" });
      map.on("mousemove", "exposure", (e) => {
        const p = e.features?.[0]?.properties as Record<string, unknown> | undefined;
        if (!p) return;
        popup
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="regen-popup">` +
              (p.locality ? `<strong>${p.locality}</strong><br/>` : "") +
              `${p.shipments} at-risk shipment${Number(p.shipments) === 1 ? "" : "s"}` +
              (p.totalValueCad != null ? ` · ~$${Number(p.totalValueCad).toLocaleString()}` : "") +
              `</div>`,
          )
          .addTo(map);
      });
      map.on("mouseleave", "exposure", () => popup.remove());
      map.on("mousemove", "memories", (e) => {
        const p = e.features?.[0]?.properties as Record<string, unknown> | undefined;
        if (!p) return;
        popup
          .setLngLat(e.lngLat)
          .setHTML(`<div class="regen-popup"><strong>${p.kind}</strong><br/>${p.text}</div>`)
          .addTo(map);
      });
      map.on("mouseleave", "memories", () => popup.remove());
      map.on("mousemove", "roadEvents", (e) => {
        const p = e.features?.[0]?.properties as Record<string, unknown> | undefined;
        if (!p) return;
        popup
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="regen-popup"><strong>${p.roadway ?? p.kind}</strong> ${p.direction ?? ""}<br/>` +
              `${String(p.description ?? "").slice(0, 140)}<br/>` +
              `<em>Ontario 511 · fetched ${String(p.fetchedAt).slice(0, 16)}</em></div>`,
          )
          .addTo(map);
      });
      map.on("mouseleave", "roadEvents", () => popup.remove());
      map.on("mousemove", "bookings", (e) => {
        const p = e.features?.[0]?.properties as Record<string, unknown> | undefined;
        if (!p) return;
        popup
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="regen-popup"><strong>${p.dock} · ${p.carrier}</strong><br/>${p.facility ?? ""} until ${String(p.windowEnd).slice(0, 16)}</div>`,
          )
          .addTo(map);
      });
      map.on("mouseleave", "bookings", () => popup.remove());
      map.on("mousemove", "shipments", (e) => {
        const p = e.features?.[0]?.properties as Record<string, unknown> | undefined;
        if (!p) return;
        popup
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="regen-popup"><strong>${p.carrier ?? "shipment"}</strong> · ${p.status}<br/>` +
              `${p.commodity ?? ""}${p.valueCad != null ? ` · ~$${Number(p.valueCad).toLocaleString()}` : ""}` +
              (p.dest ? `<br/>→ ${p.dest}` : "") +
              (p.note ? `<br/><em>${p.note}</em>` : "") +
              `</div>`,
          )
          .addTo(map);
      });
      map.on("mouseleave", "shipments", () => popup.remove());

      readyRef.current = true;
      for (const [layer, data] of pendingRef.current) paintNow(layer, data);
      pendingRef.current.clear();
    });

    function paintCarriers(fc: FeatureCollection) {
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      fc.features.forEach((f) => {
        const pt = f as Feature<Point>;
        const p = (pt.properties ?? {}) as { name?: string };
        const el = document.createElement("div");
        el.className = "crew-marker";
        el.textContent = (p.name ?? "?").slice(0, 1).toUpperCase();
        el.title = p.name ?? "carrier";
        const marker = new Marker({ element: el, anchor: "center" })
          .setLngLat(pt.geometry.coordinates as [number, number])
          .setPopup(new Popup({ offset: 12 }).setHTML(`<div class="regen-popup"><strong>${p.name}</strong><br/>depot</div>`))
          .addTo(map);
        markersRef.current.push(marker);
      });
    }

    function paintNow(layer: LayerId, geojson: FeatureCollection) {
      dataRef.current.set(layer, geojson);
      if (layer === "carriers") {
        paintCarriers(geojson);
        return;
      }
      (map.getSource(layer) as GeoJSONSource | undefined)?.setData(geojson);
      const n = geojson.features.length;
      if (layer === "roadEvents" && n > 0) {
        animateReveal(map, "roadEvents", "circle-opacity", "idx", n, 0.85, 900);
      } else if (layer === "shipments" && n > 0) {
        animateReveal(map, "shipments", "circle-opacity", "idx", n, 0.95, 700);
      } else if (layer === "exposure" && n > 0) {
        animateReveal(map, "exposure", "fill-opacity", "dist", n, 0.6, 600);
      }
    }

    apiRef.current = {
      paint(layer, geojson) {
        if (process.env.NODE_ENV !== "production") {
          const w = window as unknown as { __paints?: Record<string, number> };
          (w.__paints ??= {})[layer] = geojson.features.length;
        }
        if (!readyRef.current) {
          pendingRef.current.set(layer, geojson);
          return;
        }
        paintNow(layer, geojson);
      },
      flyToBbox(bbox) {
        map.fitBounds(
          [
            [bbox[0], bbox[1]],
            [bbox[2], bbox[3]],
          ],
          { padding: 48, duration: 1200 },
        );
      },
      setVisible(layer, visible) {
        if (layer === "carriers") {
          for (const m of markersRef.current)
            m.getElement().style.display = visible ? "" : "none";
          return;
        }
        for (const id of SUBLAYERS[layer] ?? [layer])
          if (map.getLayer(id))
            map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
      },
      focusPoint(lon, lat, label) {
        map.flyTo({ center: [lon, lat], zoom: 13.5, duration: 900 });
        new Popup({ offset: 10, maxWidth: "220px" })
          .setLngLat([lon, lat])
          .setHTML(`<div class="regen-popup"><strong>${label}</strong></div>`)
          .addTo(map);
      },
      highlightExtreme(which) {
        const fc = dataRef.current.get("exposure");
        if (!fc || fc.features.length === 0) return;
        // The client already holds the scored surface, so this is a lookup over
        // what the map has — no new query, no model turn, no round trip.
        let extreme = fc.features[0] as Feature<Polygon>;
        for (const f of fc.features) {
          const g = (f.properties?.shipments ?? 0) as number;
          const e = (extreme.properties?.shipments ?? 0) as number;
          if (which === "worst" ? g > e : g < e) extreme = f as Feature<Polygon>;
        }
        (map.getSource("highlight") as GeoJSONSource | undefined)?.setData({
          type: "FeatureCollection",
          features: [extreme],
        });
        const ring = extreme.geometry.coordinates[0];
        const [lon, lat] = ring[0];
        map.flyTo({ center: [lon, lat], zoom: 12, duration: 900 });
        setTimeout(() => {
          (map.getSource("highlight") as GeoJSONSource | undefined)?.setData(EMPTY);
        }, 6000);
      },
    };
    onApiReady?.();

    return () => {
      apiRef.current = null;
      onApiReady?.();
      mapRef.current = null;
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      map.remove();
    };
    // center is a fixed workspace coordinate; values are listed to avoid
    // rebuilding the map when an equivalent object is created by the caller.
  }, [apiRef, center.lat, center.lon, onApiReady, theme]);

  return <div ref={containerRef} className="h-full w-full" />;
}
