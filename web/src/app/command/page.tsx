"use client";

import Link from "next/link";
import { ArrowUpRight, BrainCircuit, RefreshCw, Route, Sparkles } from "lucide-react";
import { DataState } from "@/components/data-state";
import DecisionLedger from "@/components/decision-ledger";
import MetricStrip from "@/components/metric-strip";
import { useOperations } from "@/components/operations-provider";
import PageHeader from "@/components/page-header";
import ShipmentList from "@/components/shipment-list";
import { useRuntime } from "@/components/runtime-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatCad, formatSla } from "@/lib/operations";

export default function CommandPage() {
  const { data, refresh } = useOperations();
  const { setCopilotOpen } = useRuntime();
  const risks = [...(data?.shipments ?? [])]
    .filter((shipment) => shipment.risk)
    .sort((a, b) => (a.risk?.slaHours ?? Infinity) - (b.risk?.slaHours ?? Infinity));

  return (
    <DataState>
      <div className="page-stack command-page">
        <PageHeader
          eyebrow="Thursday · Toronto, Ontario"
          title={risks.length ? `${risks.length} loads need a decision.` : "The network is in control."}
          description="Live corridor events meet institutional lane memory, with every approved action sealed to its evidence."
          actions={
            <>
              <Button variant="outline" onClick={() => void refresh()}><RefreshCw /> Refresh</Button>
              <Button onClick={() => setCopilotOpen(true)}><Sparkles /> Brief me</Button>
            </>
          }
        />

        <MetricStrip />

        <div className="command-primary-grid">
          <DecisionLedger />

          <aside className="panel-card exception-panel" aria-labelledby="exception-title">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Prioritized by value + SLA</span>
                <h2 id="exception-title">Exception queue</h2>
              </div>
              <Badge variant={risks.length ? "danger" : "success"}>{risks.length} open</Badge>
            </div>

            <div className="exception-list">
              {risks.length === 0 ? (
                <div className="exception-clear">
                  <span><Route /></span>
                  <strong>No loads near a full closure</strong>
                  <p>The five-kilometre spatial screen is clear.</p>
                </div>
              ) : (
                risks.slice(0, 4).map((shipment, index) => (
                  <Link href="/shipments" key={shipment.id} className="exception-row">
                    <span className="exception-rank">0{index + 1}</span>
                    <span className="exception-main">
                      <strong>{shipment.carrier ?? "Unassigned"}</strong>
                      <small>{shipment.commodity ?? "Cargo"} → {shipment.destination ?? "destination"}</small>
                      <em>{shipment.risk?.roadway} {shipment.risk?.direction ?? ""}</em>
                    </span>
                    <span className="exception-metrics">
                      <strong>{formatSla(shipment.slaAt)}</strong>
                      <small>{formatCad(shipment.valueCad, true)}</small>
                    </span>
                    <ArrowUpRight />
                  </Link>
                ))
              )}
            </div>
            <Button variant="ghost" asChild className="panel-footer-action">
              <Link href="/shipments">Open shipment triage <ArrowUpRight /></Link>
            </Button>
          </aside>
        </div>

        <section className="panel-card active-loads-panel" aria-labelledby="active-loads-title">
          <div className="panel-heading">
            <div>
              <span className="panel-kicker">Exercise data · live operational context</span>
              <h2 id="active-loads-title">Active loads</h2>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link href="/"><Route /> Open network map</Link>
            </Button>
          </div>
          <ShipmentList shipments={data?.shipments ?? []} limit={6} />
        </section>

        <div className="memory-proof-strip">
          <span><BrainCircuit /></span>
          <div>
            <strong>The operation remembers across sessions.</strong>
            <p>{data?.stats.memories ?? 0} institutional memories and {data?.stats.decisions ?? 0} sealed decisions are available to every new dispatch conversation.</p>
          </div>
          <Button variant="ghost" asChild><Link href="/memory">Inspect memory <ArrowUpRight /></Link></Button>
        </div>
      </div>
    </DataState>
  );
}
