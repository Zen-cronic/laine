"use client";

import { useMemo, useState } from "react";
import {
  BrainCircuit,
  Database,
  FileCheck2,
  Fingerprint,
  MapPinned,
  Search,
  ShieldCheck,
  Sparkles,
  Waypoints,
} from "lucide-react";
import { DataState } from "@/components/data-state";
import DecisionLedger from "@/components/decision-ledger";
import { useOperations } from "@/components/operations-provider";
import PageHeader from "@/components/page-header";
import { useRuntime } from "@/components/runtime-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatClock } from "@/lib/operations";
import { cn } from "@/lib/utils";

function evidenceValue(value: unknown) {
  if (Array.isArray(value)) return value.length ? value.map(String).join(", ") : "None";
  if (value == null) return "Not recorded";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export default function MemoryPage() {
  const { data } = useOperations();
  const { setCopilotOpen } = useRuntime();
  const [query, setQuery] = useState("");
  const [selectedMemoryId, setSelectedMemoryId] = useState<string | null>(null);
  const [selectedDecisionId, setSelectedDecisionId] = useState<string | null>(null);

  const memories = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return (data?.memories ?? []).filter((memory) => !normalized || [memory.kind, memory.text, memory.facility]
      .filter(Boolean)
      .some((value) => value!.toLowerCase().includes(normalized)));
  }, [data, query]);
  const selectedMemory = memories.find((memory) => memory.id === selectedMemoryId) ?? memories[0] ?? null;
  const selectedDecision = data?.decisions.find((decision) => decision.id === selectedDecisionId) ?? data?.decisions[0] ?? null;

  return (
    <DataState>
      <div className="page-stack memory-page">
        <PageHeader
          eyebrow="Persistent, spatial, and transactional"
          title="Memory is the operating model."
          description="Lane knowledge, durable conversation context, booking state, and exact decision evidence live together in CockroachDB."
          actions={<Button onClick={() => setCopilotOpen(true)}><Sparkles /> Recall with the copilot</Button>}
        />

        <section className="memory-capability-strip" aria-label="Memory capabilities">
          <article><span><BrainCircuit /></span><div><small>Semantic recall</small><strong>C-SPANN vector index</strong><p>Meaning-ranked lane knowledge without a separate vector store.</p></div></article>
          <article><span><MapPinned /></span><div><small>Spatial context</small><strong>ST_DWithin geography</strong><p>Memory recalled where the shipment and facility actually are.</p></div></article>
          <article><span><ShieldCheck /></span><div><small>Atomic action</small><strong>SERIALIZABLE journal</strong><p>The action and the evidence it used commit together.</p></div></article>
        </section>

        <Tabs defaultValue="knowledge" className="memory-tabs">
          <div className="memory-tabs-toolbar">
            <TabsList>
              <TabsTrigger value="knowledge">Lane knowledge <span>{data?.stats.memories ?? 0}</span></TabsTrigger>
              <TabsTrigger value="decisions">Decision journal <span>{data?.stats.decisions ?? 0}</span></TabsTrigger>
            </TabsList>
            <label className="search-field memory-search">
              <Search />
              <span className="sr-only">Search lane memory</span>
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search constraint, site, carrier…" />
            </label>
          </div>

          <TabsContent value="knowledge">
            <div className="memory-browser">
              <section className="panel-card memory-list-panel" aria-labelledby="memory-list-title">
                <div className="panel-heading">
                  <div>
                    <span className="panel-kicker">Two scopes, one indexed scan</span>
                    <h2 id="memory-list-title">
                      {data?.stats.institutionalMemories ?? 0} institutional · {data?.stats.personalMemories ?? 0} personal
                    </h2>
                  </div>
                  <Badge variant="default"><Waypoints /> Promoted by approval</Badge>
                </div>
                <div className="memory-list">
                  {memories.map((memory) => (
                    <button key={memory.id} type="button" className={cn("memory-row", selectedMemory?.id === memory.id && "is-selected")} onClick={() => setSelectedMemoryId(memory.id)}>
                      <span className="memory-kind-icon"><BrainCircuit /></span>
                      <span>
                        <small>
                          <span className={cn("memory-scope", memory.scope)}>{memory.scope}</span>
                          {memory.kind.replaceAll("_", " ")} {memory.facility ? `· ${memory.facility}` : ""}
                        </small>
                        <strong>{memory.text}</strong>
                        <em>
                          {formatClock(memory.createdAt)}
                          {memory.operator ? ` · taught by ${memory.operator}` : ""}
                        </em>
                      </span>
                    </button>
                  ))}
                </div>
              </section>

              <aside className="memory-inspector" aria-label="Selected memory provenance">
                {selectedMemory && (
                  <>
                    <div className="memory-inspector-mark"><BrainCircuit /></div>
                    <Badge variant="default">{selectedMemory.kind.replaceAll("_", " ")}</Badge>
                    <h2>{selectedMemory.facility ?? "Network-wide lane knowledge"}</h2>
                    <blockquote>{selectedMemory.text}</blockquote>
                    <div className="memory-provenance">
                      <span><Fingerprint /><small>Memory ID</small><strong>{selectedMemory.id.slice(0, 18)}…</strong></span>
                      <span><Database /><small>Stored</small><strong>{formatClock(selectedMemory.createdAt)}</strong></span>
                      <span><MapPinned /><small>Location</small><strong>{selectedMemory.lon == null ? "Network-wide" : `${selectedMemory.lat?.toFixed(4)}, ${selectedMemory.lon.toFixed(4)}`}</strong></span>
                      <span>
                        <BrainCircuit /><small>Scope</small>
                        <strong>
                          {selectedMemory.scope === "institutional" ? "Institutional" : "Personal"}
                          {selectedMemory.operator ? ` · ${selectedMemory.operator}` : ""}
                        </strong>
                      </span>
                    </div>
                    <div className="memory-index-note">
                      <Waypoints />
                      <div>
                        {selectedMemory.scope === "institutional" && selectedMemory.promotedBy ? (
                          <>
                            <strong>Promoted by an approved decision</strong>
                            <p>
                              {selectedMemory.operator ?? "An operator"} taught this privately. It became
                              organization-wide when a human approved a decision that cited it — sealed by
                              decision {selectedMemory.promotedBy.slice(0, 8)}, in the same transaction as the action.
                            </p>
                          </>
                        ) : selectedMemory.scope === "personal" ? (
                          <>
                            <strong>Personal — not yet institutional</strong>
                            <p>
                              Held for {selectedMemory.operator ?? "this operator"} alone. No other dispatcher can
                              recall it until a human approves a decision that rests on it.
                            </p>
                          </>
                        ) : (
                          <>
                            <strong>Recall path</strong>
                            <p>Session prefix → C-SPANN similarity → optional spatial boundary → top-k evidence.</p>
                          </>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </aside>
            </div>
          </TabsContent>

          <TabsContent value="decisions">
            <div className="decision-journal-layout">
              <section className="panel-card decision-list-panel" aria-labelledby="decision-list-title">
                <div className="panel-heading">
                  <div><span className="panel-kicker">Newest first</span><h2 id="decision-list-title">Sealed actions</h2></div>
                  <Badge variant="success"><FileCheck2 /> Auditable</Badge>
                </div>
                <div className="decision-list">
                  {data?.decisions.map((decision) => (
                    <button key={decision.id} type="button" className={cn("decision-row", selectedDecision?.id === decision.id && "is-selected")} onClick={() => setSelectedDecisionId(decision.id)}>
                      <span data-kind={decision.kind}><FileCheck2 /></span>
                      <span><small>{decision.kind} · {formatClock(decision.createdAt)}</small><strong>{decision.summary}</strong><em>{decision.approvedBy ? `Approved by ${decision.approvedBy}` : "System decision"}</em></span>
                    </button>
                  ))}
                </div>
              </section>

              <aside className="decision-inspector" aria-label="Selected decision evidence">
                {selectedDecision ? (
                  <>
                    <div className="decision-inspector-heading">
                      <span><ShieldCheck /></span>
                      <div><Badge variant="success">Committed</Badge><h2>{selectedDecision.summary}</h2><p>{formatClock(selectedDecision.createdAt)} · {selectedDecision.approvedBy ? `Approved by ${selectedDecision.approvedBy}` : "System decision"}</p></div>
                    </div>
                    <div className="evidence-records">
                      {Object.entries(selectedDecision.evidence).map(([key, value]) => (
                        <div key={key}><small>{key.replaceAll("_", " ")}</small><strong>{evidenceValue(value)}</strong></div>
                      ))}
                    </div>
                    <div className="transaction-seal"><Database /><div><small>CockroachDB transaction</small><strong>{selectedDecision.id}</strong><p>Action and evidence committed atomically.</p></div></div>
                  </>
                ) : (
                  <div className="empty-inline"><FileCheck2 /><span>No decisions have been sealed yet.</span></div>
                )}
              </aside>
            </div>
            <DecisionLedger compact />
          </TabsContent>
        </Tabs>
      </div>
    </DataState>
  );
}
