"use client";

import { useEffect, useRef } from "react";
// maplibre-gl is pinned to v5: v6.3.0 loads the style JSON but silently never
// requests vector tiles (no error event, no failed request) — verified against
// an isolated CDN page 2026-08-12.
import { Map as MLMap, Marker, Popup, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Feature, FeatureCollection, Point, Polygon } from "geojson";
import type { LayerId } from "../ai/types";

// Keyless dark basemap — no API key and no self-hosted tile pipeline required.
const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };

export type MapApi = {
  paint: (layer: LayerId, geojson: FeatureCollection) => void;
  flyToBbox: (bbox: [number, number, number, number]) => void;
  setVisible: (layer: LayerId, visible: boolean) => void;
  focusPoint: (lon: number, lat: number, label: string) => void;
  highlightExtreme: (which: "best" | "worst") => void;
};

// Reveal choreography: every animation advances on a real per-feature property
// (idx = report order for outages, dist = rank for impact cells) — never a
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
  impact: ["impact", "impact-line"],
  catchment: ["catchment-fill", "catchment"],
  clearances: ["clearances-fill", "clearances"],
  assets: ["assets-fill", "assets-line", "assets-point"],
  memories: ["memories"],
  outages: ["outages"],
};

export default function MapView({
  apiRef,
  center,
}: {
  apiRef: React.MutableRefObject<MapApi | null>;
  center: { lon: number; lat: number };
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const readyRef = useRef(false);
  // Paints that arrive before style load are parked here and replayed on load.
  const pendingRef = useRef(new globalThis.Map<LayerId, FeatureCollection>());
  // Latest geojson per layer — powers highlightExtreme lookups.
  const dataRef = useRef(new globalThis.Map<LayerId, FeatureCollection>());
  const markersRef = useRef<Marker[]>([]); // crew depot markers (DOM)

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new MLMap({
      container: containerRef.current,
      style: STYLE,
      center: [center.lon, center.lat],
      zoom: 10.5,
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
      const sources: LayerId[] = ["impact", "catchment", "clearances", "assets", "memories", "outages"];
      for (const s of sources) map.addSource(s, { type: "geojson", data: EMPTY });
      map.addSource("highlight", { type: "geojson", data: EMPTY });

      map.addLayer({
        id: "impact",
        source: "impact",
        type: "fill",
        paint: {
          "fill-opacity": 0.75,
          "fill-color": [
            "interpolate", ["linear"], ["coalesce", ["get", "outages"], 0],
            0, "rgba(30,41,59,0)",
            1, "rgba(154,52,18,0.35)",
            4, "rgba(234,88,12,0.55)",
            8, "rgba(254,215,170,0.75)",
          ],
        },
      });
      map.addLayer({
        id: "impact-line",
        source: "impact",
        type: "line",
        paint: { "line-color": "rgba(251,146,60,0.35)", "line-width": 0.5 },
      });
      map.addLayer({
        id: "catchment-fill",
        source: "catchment",
        type: "fill",
        paint: { "fill-color": "rgba(214,251,255,0.07)" },
      });
      map.addLayer({
        id: "catchment",
        source: "catchment",
        type: "line",
        paint: { "line-color": "#d6fbff", "line-width": 1.5, "line-opacity": 0.85 },
      });
      map.addLayer({
        id: "clearances-fill",
        source: "clearances",
        type: "fill",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": "rgba(250,204,21,0.18)" },
      });
      map.addLayer({
        id: "clearances",
        source: "clearances",
        type: "line",
        paint: {
          "line-color": "#facc15",
          "line-width": 2.5,
          "line-dasharray": [2, 1.5],
        },
      });
      map.addLayer({
        id: "assets-fill",
        source: "assets",
        type: "fill",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": "rgba(103,232,249,0.12)" },
      });
      map.addLayer({
        id: "assets-line",
        source: "assets",
        type: "line",
        paint: {
          "line-color": [
            "case", ["==", ["geometry-type"], "Polygon"], "rgba(103,232,249,0.6)", "rgba(94,234,212,0.35)",
          ],
          "line-width": ["case", ["==", ["geometry-type"], "Polygon"], 1.2, 1],
        },
      });
      map.addLayer({
        id: "assets-point",
        source: "assets",
        type: "circle",
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": 2,
          "circle-color": "rgba(94,234,212,0.55)",
        },
      });
      map.addLayer({
        id: "memories",
        source: "memories",
        type: "circle",
        paint: {
          "circle-radius": 9,
          "circle-color": "rgba(0,0,0,0)",
          "circle-stroke-color": "#fbbf24",
          "circle-stroke-width": 2,
        },
      });
      map.addLayer({
        id: "outages",
        source: "outages",
        type: "circle",
        paint: {
          "circle-radius": [
            "case", ["==", ["get", "status"], "dispatched"], 4, 5.5,
          ],
          "circle-color": [
            "case", ["==", ["get", "status"], "dispatched"], "#a3e635", "#f87171",
          ],
          "circle-opacity": 0.9,
          "circle-stroke-color": "rgba(254,226,226,0.7)",
          "circle-stroke-width": 1,
        },
      });
      map.addLayer({
        id: "highlight",
        source: "highlight",
        type: "line",
        paint: { "line-color": "#fda4af", "line-width": 2.5 },
      });

      // Hover provenance popups.
      const popup = new Popup({ closeButton: false, closeOnClick: false, maxWidth: "240px" });
      map.on("mousemove", "impact", (e) => {
        const p = e.features?.[0]?.properties as Record<string, unknown> | undefined;
        if (!p) return;
        popup
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="regen-popup">` +
              (p.locality ? `<strong>${p.locality}</strong><br/>` : "") +
              `${p.outages} outage${Number(p.outages) === 1 ? "" : "s"}` +
              (p.residents != null ? ` · ~${p.residents} residents` : "") +
              `</div>`,
          )
          .addTo(map);
      });
      map.on("mouseleave", "impact", () => popup.remove());
      map.on("mousemove", "memories", (e) => {
        const p = e.features?.[0]?.properties as Record<string, unknown> | undefined;
        if (!p) return;
        popup
          .setLngLat(e.lngLat)
          .setHTML(`<div class="regen-popup"><strong>${p.kind}</strong><br/>${p.text}</div>`)
          .addTo(map);
      });
      map.on("mouseleave", "memories", () => popup.remove());
      map.on("mousemove", "clearances", (e) => {
        const p = e.features?.[0]?.properties as Record<string, unknown> | undefined;
        if (!p) return;
        popup
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="regen-popup"><strong>Clearance · ${p.crew}</strong><br/>${p.name ?? ""} until ${String(p.endsAt).slice(0, 16)}</div>`,
          )
          .addTo(map);
      });
      map.on("mouseleave", "clearances", () => popup.remove());

      readyRef.current = true;
      for (const [layer, data] of pendingRef.current) paintNow(layer, data);
      pendingRef.current.clear();
    });

    function paintCrews(fc: FeatureCollection) {
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      fc.features.forEach((f) => {
        const pt = f as Feature<Point>;
        const p = (pt.properties ?? {}) as { name?: string };
        const el = document.createElement("div");
        el.className = "crew-marker";
        el.textContent = (p.name ?? "?").replace(/[^0-9]/g, "").slice(0, 2) || "C";
        el.title = p.name ?? "crew";
        const marker = new Marker({ element: el, anchor: "center" })
          .setLngLat(pt.geometry.coordinates as [number, number])
          .setPopup(new Popup({ offset: 12 }).setHTML(`<div class="regen-popup"><strong>${p.name}</strong><br/>depot</div>`))
          .addTo(map);
        markersRef.current.push(marker);
      });
    }

    function paintNow(layer: LayerId, geojson: FeatureCollection) {
      dataRef.current.set(layer, geojson);
      if (layer === "crews") {
        paintCrews(geojson);
        return;
      }
      (map.getSource(layer) as GeoJSONSource | undefined)?.setData(geojson);
      const n = geojson.features.length;
      if (layer === "outages" && n > 0) {
        animateReveal(map, "outages", "circle-opacity", "idx", n, 0.9, 720);
      } else if (layer === "impact" && n > 0) {
        animateReveal(map, "impact", "fill-opacity", "dist", n, 0.75, 600);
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
        if (layer === "crews") {
          for (const m of markersRef.current)
            m.getElement().style.display = visible ? "" : "none";
          return;
        }
        for (const id of SUBLAYERS[layer] ?? [layer])
          if (map.getLayer(id))
            map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
      },
      focusPoint(lon, lat, label) {
        map.flyTo({ center: [lon, lat], zoom: 14, duration: 900 });
        new Popup({ offset: 10, maxWidth: "220px" })
          .setLngLat([lon, lat])
          .setHTML(`<div class="regen-popup"><strong>${label}</strong></div>`)
          .addTo(map);
      },
      highlightExtreme(which) {
        const fc = dataRef.current.get("impact");
        if (!fc || fc.features.length === 0) return;
        // The client already holds the scored surface, so this is a lookup over
        // what the map has — no new query, no model turn, no round trip.
        let extreme = fc.features[0] as Feature<Polygon>;
        for (const f of fc.features) {
          const g = (f.properties?.outages ?? 0) as number;
          const e = (extreme.properties?.outages ?? 0) as number;
          if (which === "worst" ? g > e : g < e) extreme = f as Feature<Polygon>;
        }
        (map.getSource("highlight") as GeoJSONSource | undefined)?.setData({
          type: "FeatureCollection",
          features: [extreme],
        });
        const ring = extreme.geometry.coordinates[0];
        const [lon, lat] = ring[0];
        map.flyTo({ center: [lon, lat], zoom: 12.5, duration: 900 });
        setTimeout(() => {
          (map.getSource("highlight") as GeoJSONSource | undefined)?.setData(EMPTY);
        }, 6000);
      },
    };

    return () => {
      apiRef.current = null;
      mapRef.current = null;
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <div ref={containerRef} className="h-full w-full" />;
}
