"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { FeatureCollection } from "geojson";
import { AlertTriangle, BrainCircuit, Building2, Layers3, MapPin, PackageSearch, Route } from "lucide-react";
import type { LayerId } from "@/ai/types";
import { formatCad, formatClock } from "@/lib/operations";
import { cn } from "@/lib/utils";
import MapView from "./map";
import { useOperations } from "./operations-provider";
import { useRuntime } from "./runtime-provider";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

const CENTER = { lon: -79.38, lat: 43.65 };

type Signal = {
  id: string;
  kind: "risk" | "event" | "facility" | "memory";
  title: string;
  detail: string;
  source: string;
  lon: number;
  lat: number;
};

const layerControls: { id: LayerId; label: string }[] = [
  { id: "routes", label: "Shipment lanes" },
  { id: "exposure", label: "Exposure cells" },
  { id: "shipments", label: "Exercise loads" },
  { id: "roadEvents", label: "Ontario 511" },
  { id: "facilities", label: "Facilities" },
  { id: "memories", label: "Lane memory" },
];

function pointCollection(
  rows: { lon: number; lat: number; properties: Record<string, unknown> }[],
): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: rows.map((row) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [row.lon, row.lat] },
      properties: row.properties,
    })),
  };
}

export default function NetworkWorkspace() {
  const { data } = useOperations();
  const { mapApi, mapEpoch, notifyMapReady, theme, isAgentOwned, claimEpoch } = useRuntime();
  const [signalFilter, setSignalFilter] = useState<Signal["kind"] | "all">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [visible, setVisible] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(layerControls.map((layer) => [layer.id, true])),
  );

  const signals = useMemo<Signal[]>(() => {
    if (!data) return [];
    const risky: Signal[] = data.shipments.filter((shipment) => shipment.risk).map((shipment) => ({
      id: `risk-${shipment.id}`,
      kind: "risk",
      title: `${shipment.carrier ?? "Carrier"} · ${shipment.commodity ?? "cargo"}`,
      detail: `${shipment.risk?.roadway} ${shipment.risk?.direction ?? ""} · ${formatCad(shipment.valueCad)}`.trim(),
      source: "5 km spatial exposure screen",
      lon: shipment.lon,
      lat: shipment.lat,
    }));
    const events: Signal[] = data.roadEvents.slice(0, 12).map((event) => ({
      id: `event-${event.id}`,
      kind: "event",
      title: `${event.roadway ?? "Road event"} ${event.direction ?? ""}`.trim(),
      detail: event.description ?? event.kind,
      source: `Ontario 511 · ${formatClock(event.fetchedAt)}`,
      lon: event.lon,
      lat: event.lat,
    }));
    const facilities: Signal[] = data.facilities.filter((facility) => facility.category === "demo_dc").map((facility) => ({
      id: `facility-${facility.id}`,
      kind: "facility",
      title: facility.name ?? "Exercise distribution centre",
      detail: `${facility.docks} docks · ${facility.activeBookings} active bookings`,
      source: "Exercise facility at real logistics cluster",
      lon: facility.lon,
      lat: facility.lat,
    }));
    const memories: Signal[] = data.memories.filter((memory) => memory.lon != null && memory.lat != null).slice(0, 10).map((memory) => ({
      id: `memory-${memory.id}`,
      kind: "memory",
      title: memory.facility ?? memory.kind.replaceAll("_", " "),
      detail: memory.text,
      source: "CockroachDB institutional memory",
      lon: memory.lon!,
      lat: memory.lat!,
    }));
    return [...risky, ...events, ...facilities, ...memories];
  }, [data]);

  const filteredSignals = signalFilter === "all" ? signals : signals.filter((signal) => signal.kind === signalFilter);
  const selected = signals.find((signal) => signal.id === selectedId) ?? filteredSignals[0] ?? null;

  useEffect(() => {
    if (!data || !mapApi.current) return;

    const shipments = pointCollection(data.shipments.map((shipment, index) => ({
      lon: shipment.lon,
      lat: shipment.lat,
      properties: {
        idx: index,
        carrier: shipment.carrier,
        commodity: shipment.commodity,
        valueCad: shipment.valueCad,
        status: shipment.risk ? "at_risk" : shipment.status,
        dest: shipment.destination,
        note: shipment.note,
      },
    })));
    const roadEvents = pointCollection(data.roadEvents.map((event, index) => ({
      lon: event.lon,
      lat: event.lat,
      properties: {
        idx: index,
        kind: event.kind,
        roadway: event.roadway,
        direction: event.direction,
        description: event.description,
        closure: event.closure,
        lanesAffected: event.lanesAffected,
        fetchedAt: event.fetchedAt,
      },
    })));
    const facilities = pointCollection(data.facilities.map((facility, index) => ({
      lon: facility.lon,
      lat: facility.lat,
      properties: {
        idx: index,
        name: facility.name,
        category: facility.category,
        demo: facility.category === "demo_dc",
      },
    })));
    const memories = pointCollection(data.memories
      .filter((memory) => memory.lon != null && memory.lat != null)
      .map((memory, index) => ({
        lon: memory.lon!,
        lat: memory.lat!,
        properties: { idx: index, kind: memory.kind, text: memory.text },
      })));
    const facilityByName = new Map(data.facilities.map((facility) => [facility.name, facility]));
    const bookings = pointCollection(data.bookings.flatMap((booking, index) => {
      const facility = facilityByName.get(booking.facility);
      return facility
        ? [{
            lon: facility.lon,
            lat: facility.lat,
            properties: {
              idx: index,
              carrier: booking.carrier,
              dock: booking.dock,
              facility: booking.facility,
              windowStart: booking.windowStart,
              windowEnd: booking.windowEnd,
            },
          }]
        : [];
    }));
    const routes: FeatureCollection = {
      type: "FeatureCollection",
      features: data.shipments.flatMap((shipment) => {
        if (shipment.originLon == null || shipment.originLat == null || shipment.destinationLon == null || shipment.destinationLat == null) return [];
        return [{
          type: "Feature" as const,
          geometry: {
            type: "LineString" as const,
            coordinates: [
              [shipment.originLon, shipment.originLat],
              [shipment.lon, shipment.lat],
              [shipment.destinationLon, shipment.destinationLat],
            ],
          },
          properties: { risk: Boolean(shipment.risk), shipmentId: shipment.id },
        }];
      }),
    };

    // The dashboard paints the standing operational picture. Any layer the
    // agent has already answered with is HIS — repainting it here is what made
    // six of the agent's tools invisible fifteen seconds after they ran.
    const dashboardPaints: [LayerId, FeatureCollection][] = [
      ["routes", routes],
      ["shipments", shipments],
      ["roadEvents", roadEvents],
      ["facilities", facilities],
      ["memories", memories],
      ["bookings", bookings],
      ["exposure", data.exposure],
    ];
    for (const [layer, collection] of dashboardPaints) {
      if (isAgentOwned(layer)) continue;
      mapApi.current.paint(layer, collection);
    }
    for (const layer of layerControls) mapApi.current.setVisible(layer.id, visible[layer.id] !== false);
  }, [data, mapApi, mapEpoch, visible, isAgentOwned, claimEpoch]);

  function toggleLayer(layer: LayerId) {
    setVisible((current) => ({ ...current, [layer]: !current[layer] }));
    mapApi.current?.setVisible(layer, !visible[layer]);
  }

  function selectSignal(signal: Signal) {
    setSelectedId(signal.id);
    mapApi.current?.focusPoint(signal.lon, signal.lat, signal.title);
  }

  const signalIcon = {
    risk: AlertTriangle,
    event: Route,
    facility: Building2,
    memory: BrainCircuit,
  };

  return (
    <div className="network-workspace">
      <section className="network-sidebar" aria-label="Network signals">
        <div className="network-filter-bar" aria-label="Filter network signals">
          {(["all", "risk", "event", "facility", "memory"] as const).map((filter) => (
            <button key={filter} type="button" className={cn(signalFilter === filter && "is-active")} onClick={() => setSignalFilter(filter)}>
              {filter === "all" ? "All" : filter === "event" ? "Live" : filter}
            </button>
          ))}
        </div>

        <div className="network-signal-summary">
          <span><strong>{filteredSignals.length}</strong> visible signals</span>
          <Badge variant="neutral">GTA corridor</Badge>
        </div>

        <div className="network-signal-list">
          {filteredSignals.map((signal) => {
            const Icon = signalIcon[signal.kind];
            return (
              <button key={signal.id} type="button" className={cn("network-signal", selected?.id === signal.id && "is-selected")} onClick={() => selectSignal(signal)}>
                <span className="network-signal-icon" data-kind={signal.kind}><Icon /></span>
                <span>
                  <small>{signal.kind}</small>
                  <strong>{signal.title}</strong>
                  <em>{signal.detail}</em>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="network-map-panel" aria-label="Toronto freight network map">
        <MapView apiRef={mapApi} center={CENTER} theme={theme} onApiReady={notifyMapReady} />
        <div className="map-toolbar">
          <div className="map-toolbar-title"><Layers3 /> Layers</div>
          {layerControls.map((layer) => (
            <button key={layer.id} type="button" className={cn(visible[layer.id] && "is-active")} onClick={() => toggleLayer(layer.id)} aria-pressed={visible[layer.id]}>
              <i /> {layer.label}
            </button>
          ))}
        </div>
        <div className="map-legend" aria-label="Map legend">
          <span><i className="legend-route-risk" /> Exposed lane</span>
          <span><i className="legend-route" /> Active lane</span>
          <span><i className="legend-event" /> Live event</span>
          <span><i className="legend-memory" /> Memory</span>
        </div>

        {selected && (
          <aside className="map-inspector">
            <div className="map-inspector-kicker"><MapPin /> Selected {selected.kind}</div>
            <h2>{selected.title}</h2>
            <p>{selected.detail}</p>
            <span>{selected.source}</span>
            {selected.kind === "risk" && <Button size="sm" asChild><Link href="/shipments"><PackageSearch /> Open shipment</Link></Button>}
          </aside>
        )}
      </section>
    </div>
  );
}
