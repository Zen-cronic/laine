"use client";

import { useMemo, useState } from "react";
import {
  AlertOctagon,
  BadgeCheck,
  BrainCircuit,
  Check,
  Database,
  PackageSearch,
  ShieldCheck,
} from "lucide-react";
import { formatCad, formatClock, formatSla } from "@/lib/operations";
import { cn } from "@/lib/utils";
import { useOperations } from "./operations-provider";
import { Badge } from "./ui/badge";

type LedgerStage = {
  label: string;
  title: string;
  detail: string;
  meta: string;
  state: "complete" | "active" | "pending";
  icon: typeof AlertOctagon;
};

export default function DecisionLedger({ compact = false }: { compact?: boolean }) {
  const { data } = useOperations();
  const [selected, setSelected] = useState(0);

  const stages = useMemo<LedgerStage[]>(() => {
    const riskyFallback = [...(data?.shipments ?? [])]
      .filter((shipment) => shipment.risk)
      .sort((a, b) => (a.risk?.slaHours ?? Infinity) - (b.risk?.slaHours ?? Infinity))[0];
    const decision = data?.decisions.find((candidate) => candidate.kind === "reroute");
    const evidenceShipmentId = typeof decision?.evidence.shipment_id === "string"
      ? decision.evidence.shipment_id
      : null;
    const evidenceEventIds = Array.isArray(decision?.evidence.event_ids)
      ? decision.evidence.event_ids.filter((id): id is string => typeof id === "string")
      : [];
    const evidenceMemoryIds = Array.isArray(decision?.evidence.memory_ids)
      ? decision.evidence.memory_ids.filter((id): id is string => typeof id === "string")
      : [];
    const shipment = data?.shipments.find((candidate) => candidate.id === evidenceShipmentId) ?? riskyFallback;
    const event = data?.roadEvents.find((candidate) => candidate.id === evidenceEventIds[0])
      ?? (shipment?.risk ? data?.roadEvents.find((candidate) => candidate.id === shipment.risk?.eventId) : null)
      ?? data?.roadEvents.find((candidate) => candidate.closure);
    const memory = data?.memories.find((candidate) => candidate.id === evidenceMemoryIds[0]) ?? data?.memories[0];

    return [
      {
        label: "Live disruption",
        title: event?.roadway ? `${event.roadway} ${event.direction ?? ""}`.trim() : "Awaiting live event",
        detail: event?.description ?? "Ontario 511 has not returned a current disruption for this corridor.",
        meta: `Ontario 511 · ${formatClock(event?.fetchedAt ?? data?.liveFetchedAt ?? null)}`,
        state: event ? "complete" : "active",
        icon: AlertOctagon,
      },
      {
        label: "Exposed shipment",
        title: shipment ? `${shipment.carrier ?? "Carrier"} · ${shipment.commodity ?? "cargo"}` : "No exposed shipment",
        detail: shipment
          ? `${formatCad(shipment.valueCad)} headed to ${shipment.destination ?? "the destination"}.`
          : "No exercise shipment is currently within five kilometres of a full closure.",
        meta: shipment ? (decision ? "Shipment ID sealed in evidence" : `SLA in ${formatSla(shipment.slaAt)}`) : "Spatial screen clear",
        state: shipment ? "complete" : "pending",
        icon: PackageSearch,
      },
      {
        label: "Recalled lane memory",
        title: memory?.facility ?? memory?.kind.replaceAll("_", " ") ?? "No memory recalled",
        detail: memory?.text ?? "The agent will query institutional lane knowledge before proposing an action.",
        meta: memory ? "C-SPANN vector recall · CockroachDB" : "Awaiting semantic recall",
        state: memory ? "complete" : "pending",
        icon: BrainCircuit,
      },
      {
        label: "Agent proposal",
        title: decision ? "Reroute plan accepted" : shipment ? `Reroute ${shipment.carrier ?? "carrier"}` : "No proposal required",
        detail: decision?.summary ?? (shipment?.risk
          ? `Avoid the ${shipment.risk.roadway} disruption and preserve a destination dock window.`
          : "The copilot will propose a bounded action when a load becomes exposed."),
        meta: decision ? "Evidence re-derived at approval" : shipment ? "Ready for dispatcher review" : "Standing by",
        state: decision ? "complete" : shipment ? "active" : "pending",
        icon: BadgeCheck,
      },
      {
        label: "Human approval",
        title: decision?.approvedBy ? `Approved by ${decision.approvedBy}` : "Dispatcher gate",
        detail: decision
          ? "The action crossed the human-in-the-loop boundary with the cited evidence attached."
          : "LaneMemory cannot execute a reroute or dock booking without explicit approval.",
        meta: decision ? formatClock(decision.createdAt) : "Irreversible action blocked",
        state: decision ? "complete" : "pending",
        icon: ShieldCheck,
      },
      {
        label: "Serializable commit",
        title: decision ? "CockroachDB transaction sealed" : "Commit not started",
        detail: decision
          ? "The reroute and its exact evidence were recorded atomically in the decision journal."
          : "The transaction begins only after human approval; no partial decision can be recorded.",
        meta: decision ? `TX · ${decision.id.slice(0, 13)}…` : "CockroachDB · SERIALIZABLE",
        state: decision ? "complete" : "pending",
        icon: Database,
      },
    ];
  }, [data]);

  const activeStage = stages[Math.min(selected, stages.length - 1)];
  const ActiveIcon = activeStage.icon;

  return (
    <section className={cn("ledger-card", compact && "is-compact")} aria-labelledby={compact ? "compact-ledger-title" : "ledger-title"}>
      <div className="panel-heading">
        <div>
          <span className="panel-kicker">Decision evidence</span>
          <h2 id={compact ? "compact-ledger-title" : "ledger-title"}>The Decision Ledger</h2>
        </div>
        <Badge variant="success"><Check /> Transaction-aware</Badge>
      </div>

      <div className="ledger-flow" aria-label="Decision lifecycle">
        {stages.map((stage, index) => {
          const Icon = stage.icon;
          return (
            <button
              key={stage.label}
              type="button"
              className={cn("ledger-node", selected === index && "is-selected")}
              data-state={stage.state}
              onClick={() => setSelected(index)}
              aria-pressed={selected === index}
            >
              <span className="ledger-node-index">{stage.state === "complete" ? <Check /> : index + 1}</span>
              <Icon className="ledger-node-icon" />
              <span className="ledger-node-copy">
                <small>{stage.label}</small>
                <strong>{stage.title}</strong>
              </span>
            </button>
          );
        })}
      </div>

      <div className="ledger-inspector" role="status">
        <span className="ledger-inspector-icon"><ActiveIcon /></span>
        <div>
          <small>{activeStage.label}</small>
          <strong>{activeStage.title}</strong>
          <p>{activeStage.detail}</p>
        </div>
        <span className="ledger-inspector-meta">{activeStage.meta}</span>
      </div>
    </section>
  );
}
