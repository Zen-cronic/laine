"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BrainCircuit,
  CheckCircle2,
  Clock3,
  MapPin,
  Search,
  ShieldCheck,
  Sparkles,
  Truck,
} from "lucide-react";
import { DataState } from "@/components/data-state";
import { useOperations } from "@/components/operations-provider";
import PageHeader from "@/components/page-header";
import ShipmentList from "@/components/shipment-list";
import { useRuntime } from "@/components/runtime-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatCad, formatClock, formatSla } from "@/lib/operations";
import { cn } from "@/lib/utils";

type Filter = "all" | "risk" | "in_transit" | "rerouted";

export default function ShipmentsPage() {
  const { data } = useOperations();
  const { setCopilotOpen } = useRuntime();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const shipments = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return (data?.shipments ?? []).filter((shipment) => {
      const matchesFilter = filter === "all"
        || (filter === "risk" && Boolean(shipment.risk))
        || (filter === "in_transit" && shipment.status === "in_transit" && !shipment.risk)
        || (filter === "rerouted" && shipment.status === "rerouted");
      const matchesQuery = !normalized || [shipment.carrier, shipment.commodity, shipment.origin, shipment.destination, shipment.risk?.roadway]
        .filter(Boolean)
        .some((value) => value!.toLowerCase().includes(normalized));
      return matchesFilter && matchesQuery;
    });
  }, [data, filter, query]);

  const selected = shipments.find((shipment) => shipment.id === selectedId) ?? shipments[0] ?? null;
  const event = selected?.risk ? data?.roadEvents.find((candidate) => candidate.id === selected.risk?.eventId) : null;
  const memory = data?.memories.find((candidate) => candidate.facility === selected?.destination) ?? data?.memories[0];
  const riskCount = data?.shipments.filter((shipment) => shipment.risk).length ?? 0;

  return (
    <DataState>
      <div className="page-stack shipments-page">
        <PageHeader
          eyebrow="Exercise fleet · decisions use live context"
          title="Triage the load, then inspect the evidence."
          description="Every status is backed by the shipment record, its live corridor context, and the memory available to the dispatcher agent."
          actions={<Button onClick={() => setCopilotOpen(true)}><Sparkles /> Ask LaneMemory</Button>}
        />

        <div className="shipments-toolbar">
          <label className="search-field">
            <Search />
            <span className="sr-only">Search shipments</span>
            <input value={query} onChange={(eventValue) => setQuery(eventValue.target.value)} placeholder="Carrier, commodity, facility, roadway…" />
          </label>
          <div className="filter-segment" aria-label="Shipment status filter">
            {([
              ["all", "All", data?.shipments.length ?? 0],
              ["risk", "At risk", riskCount],
              ["in_transit", "In transit", data?.shipments.filter((shipment) => shipment.status === "in_transit" && !shipment.risk).length ?? 0],
              ["rerouted", "Rerouted", data?.shipments.filter((shipment) => shipment.status === "rerouted").length ?? 0],
            ] as const).map(([value, label, count]) => (
              <button key={value} type="button" className={cn(filter === value && "is-active")} onClick={() => setFilter(value)}>
                {label}<span>{count}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="shipments-layout">
          <section className="panel-card shipments-list-panel" aria-labelledby="shipment-table-title">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Sorted by nearest SLA</span>
                <h2 id="shipment-table-title">{shipments.length} visible loads</h2>
              </div>
              <Badge variant="neutral">Toronto / GTA</Badge>
            </div>
            <ShipmentList shipments={shipments} selectedId={selected?.id} onSelect={(shipment) => setSelectedId(shipment.id)} />
          </section>

          <aside className="shipment-inspector" aria-label="Selected shipment details">
            {selected ? (
              <>
                <div className="inspector-header">
                  <span className="carrier-monogram">{(selected.carrier ?? "?").slice(0, 2).toUpperCase()}</span>
                  <div>
                    <Badge variant={selected.risk ? "danger" : selected.status === "rerouted" ? "success" : "default"}>
                      {selected.risk ? "At risk" : selected.status === "rerouted" ? "Rerouted" : "In transit"}
                    </Badge>
                    <h2>{selected.carrier ?? "Unassigned carrier"}</h2>
                    <p>{selected.commodity ?? "Commodity not declared"}</p>
                  </div>
                </div>

                <div className="lane-summary">
                  <span><MapPin /></span>
                  <div><small>Origin</small><strong>{selected.origin ?? "Not declared"}</strong></div>
                  <ArrowRight />
                  <div><small>Destination</small><strong>{selected.destination ?? "Not declared"}</strong></div>
                </div>

                <div className="inspector-metrics">
                  <div><Clock3 /><span><small>SLA remaining</small><strong>{formatSla(selected.slaAt)}</strong></span></div>
                  <div><Truck /><span><small>Declared cargo</small><strong>{formatCad(selected.valueCad)}</strong></span></div>
                </div>

                {selected.risk ? (
                  <div className="evidence-stack">
                    <article className="evidence-card is-live">
                      <span><AlertTriangle /></span>
                      <div>
                        <small>Live event · Ontario 511</small>
                        <strong>{selected.risk.roadway} {selected.risk.direction ?? ""}</strong>
                        <p>{selected.risk.description ?? event?.description ?? "Full corridor closure"}</p>
                        <em>Fetched {formatClock(event?.fetchedAt ?? data?.liveFetchedAt ?? null)}</em>
                      </div>
                    </article>
                    <article className="evidence-card is-memory">
                      <span><BrainCircuit /></span>
                      <div>
                        <small>Recalled institutional memory</small>
                        <strong>{memory?.facility ?? memory?.kind.replaceAll("_", " ") ?? "Lane context"}</strong>
                        <p>{memory?.text ?? "No matching lane memory has been recalled yet."}</p>
                        <em>C-SPANN semantic recall</em>
                      </div>
                    </article>
                  </div>
                ) : (
                  <div className="inspector-clear-state">
                    <CheckCircle2 />
                    <div><strong>No current exposure</strong><p>This load is outside the five-kilometre full-closure screen.</p></div>
                  </div>
                )}

                <div className="inspector-action-bar">
                  <span><ShieldCheck /> Human approval required before execution</span>
                  <Button variant={selected.risk ? "accent" : "outline"} onClick={() => setCopilotOpen(true)}>
                    <Sparkles /> {selected.risk ? "Review reroute" : "Ask about load"}
                  </Button>
                </div>
              </>
            ) : (
              <div className="inspector-clear-state"><Truck /><div><strong>No load selected</strong><p>Adjust the filters to inspect an exercise shipment.</p></div></div>
            )}
          </aside>
        </div>
      </div>
    </DataState>
  );
}
