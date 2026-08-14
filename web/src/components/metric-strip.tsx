"use client";

import { AlertTriangle, CalendarClock, CircleDollarSign, PackageCheck } from "lucide-react";
import { formatCad } from "@/lib/operations";
import { useOperations } from "./operations-provider";

export default function MetricStrip() {
  const { data } = useOperations();
  const shipments = data?.shipments ?? [];
  const risks = shipments.filter((shipment) => shipment.risk);
  const exposedValue = risks.reduce((sum, shipment) => sum + (shipment.valueCad ?? 0), 0);
  const openDocks = (data?.facilities ?? []).reduce(
    (sum, facility) => sum + Math.max(0, facility.docks - facility.activeBookings),
    0,
  );

  const metrics = [
    {
      label: "Active loads",
      value: String(shipments.length),
      detail: `${shipments.filter((shipment) => shipment.status === "rerouted").length} rerouted`,
      icon: PackageCheck,
      tone: "primary",
    },
    {
      label: "Needs a decision",
      value: String(risks.length),
      detail: risks.length ? "Near a live full closure" : "No current exposure",
      icon: AlertTriangle,
      tone: risks.length ? "warning" : "success",
    },
    {
      label: "Cargo exposed",
      value: formatCad(exposedValue, true),
      detail: "Declared value near closures",
      icon: CircleDollarSign,
      tone: "neutral",
    },
    {
      label: "Open dock windows",
      value: String(openDocks),
      detail: `${data?.stats.bookings ?? 0} active bookings`,
      icon: CalendarClock,
      tone: "neutral",
    },
  ];

  return (
    <section className="metric-strip" aria-label="Operations summary">
      {metrics.map((metric) => {
        const Icon = metric.icon;
        return (
          <article key={metric.label} className="metric-card" data-tone={metric.tone}>
            <div className="metric-heading">
              <span>{metric.label}</span>
              <Icon />
            </div>
            <strong>{metric.value}</strong>
            <small>{metric.detail}</small>
          </article>
        );
      })}
    </section>
  );
}
