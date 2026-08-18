"use client";

import { DatabaseZap, Layers3, Radio, RefreshCw, Sparkles } from "lucide-react";
import { DataState } from "@/components/data-state";
import NetworkWorkspace from "@/components/network-workspace";
import { useOperations } from "@/components/operations-provider";
import PageHeader from "@/components/page-header";
import { useRuntime } from "@/components/runtime-provider";
import { Button } from "@/components/ui/button";

export default function RegenMapPage() {
  const { data, refresh } = useOperations();
  const { setCopilotOpen } = useRuntime();

  return (
    <DataState>
      <div className="page-stack network-page">
        <PageHeader
          eyebrow="Network map · Powered by CockroachDB"
          title="See the freight network remember."
          description="A live GTA operations map where Ontario 511 disruptions, exercise loads, spatial exposure, and institutional lane memory resolve into one durable operational picture."
          actions={
            <>
              <Button variant="outline" onClick={() => void refresh()}><RefreshCw /> Refresh layers</Button>
              <Button onClick={() => setCopilotOpen(true)}><Sparkles /> Ask about this map</Button>
            </>
          }
        />

        {/* Named on screen, not just spoken: the hackathon's 2026-08-15 video
            guidance asks for the specific CockroachDB features and AWS services
            to be visible. Driven by the live provider switches, so it cannot
            credit a service that is currently mocked. */}
        <div className="stack-strip" aria-label="Live stack">
          {(data?.stack ?? []).map((entry) => (
            <span key={entry.label} data-live={entry.live ? "true" : "false"}>
              <strong>{entry.label}</strong>
              <em>{entry.detail}</em>
            </span>
          ))}
        </div>

        <div className="regen-proof-strip" aria-label="Network map data sources">
          <span>
            <DatabaseZap />
            <small>Persistent intelligence</small>
            <strong>{data?.stats.memories ?? 0} memories · {data?.stats.decisions ?? 0} sealed decisions</strong>
          </span>
          <span>
            <Radio />
            <small>Live ground truth</small>
            <strong>{data?.stats.roadEvents ?? 0} Ontario 511 events</strong>
          </span>
          <span>
            <Layers3 />
            <small>Operational canvas</small>
            <strong>Routes · exposure · facilities</strong>
          </span>
        </div>
        <NetworkWorkspace />
      </div>
    </DataState>
  );
}
