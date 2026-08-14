"use client";

import { ArrowRight, Clock3, MapPin, PackageOpen } from "lucide-react";
import type { ShipmentSummary } from "@/lib/operations";
import { formatCad, formatSla } from "@/lib/operations";
import { cn } from "@/lib/utils";
import { Badge } from "./ui/badge";

function shipmentStatus(shipment: ShipmentSummary) {
  if (shipment.risk) return { label: "At risk", variant: "danger" as const };
  if (shipment.status === "rerouted") return { label: "Rerouted", variant: "success" as const };
  return { label: "In transit", variant: "default" as const };
}

export default function ShipmentList({
  shipments,
  selectedId,
  onSelect,
  limit,
}: {
  shipments: ShipmentSummary[];
  selectedId?: string;
  onSelect?: (shipment: ShipmentSummary) => void;
  limit?: number;
}) {
  const visible = typeof limit === "number" ? shipments.slice(0, limit) : shipments;

  if (visible.length === 0) {
    return (
      <div className="empty-inline">
        <PackageOpen />
        <span>No shipments match this view.</span>
      </div>
    );
  }

  return (
    <div className="shipment-table" role="table" aria-label="Exercise shipments">
      <div className="shipment-row shipment-header" role="row">
        <span role="columnheader">Load</span>
        <span role="columnheader">Lane</span>
        <span role="columnheader">SLA</span>
        <span role="columnheader">Value</span>
        <span role="columnheader">State</span>
      </div>
      {visible.map((shipment) => {
        const status = shipmentStatus(shipment);
        return (
          <button
            key={shipment.id}
            type="button"
            className={cn("shipment-row shipment-data-row", selectedId === shipment.id && "is-selected")}
            role="row"
            onClick={() => onSelect?.(shipment)}
          >
            <span role="cell" className="shipment-load-cell">
              <i>{(shipment.carrier ?? "?").slice(0, 2).toUpperCase()}</i>
              <span>
                <strong>{shipment.carrier ?? "Unassigned carrier"}</strong>
                <small>{shipment.commodity ?? "Commodity not declared"}</small>
              </span>
            </span>
            <span role="cell" className="shipment-lane-cell">
              <MapPin />
              <span>{shipment.origin ?? "Origin"}</span>
              <ArrowRight />
              <span>{shipment.destination ?? "Destination"}</span>
            </span>
            <span role="cell" className="shipment-sla-cell"><Clock3 /> {formatSla(shipment.slaAt)}</span>
            <span role="cell" className="shipment-value-cell">{formatCad(shipment.valueCad)}</span>
            <span role="cell"><Badge variant={status.variant}>{status.label}</Badge></span>
          </button>
        );
      })}
    </div>
  );
}
