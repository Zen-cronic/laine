"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import type { FeatureCollection } from "geojson";
import { Check, Database, LoaderCircle, Send, ShieldCheck, Sparkles, X } from "lucide-react";
import type { LayerId, MapLayerData, RegenUIMessage } from "@/ai/types";
import { cn } from "@/lib/utils";
import { useRuntime } from "./runtime-provider";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

function getSessionId() {
  if (typeof window === "undefined") return "";
  let id = localStorage.getItem("lane-session");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("lane-session", id);
  }
  return id;
}

const suggestedPrompts = [
  "What is exposed by live GTA closures?",
  "Recall dock constraints at our busiest DC",
  "Run the two-carrier slot race",
];

export default function Chat() {
  const [input, setInput] = useState("");
  const [sessionId] = useState(getSessionId);
  const { mapApi, mapEpoch, claimLayer } = useRuntime();
  const scrollRef = useRef<HTMLDivElement>(null);
  const { messages, sendMessage, status, setMessages } = useChat<RegenUIMessage>({
    transport: new DefaultChatTransport({
      api: "/api/chat",
      body: { sessionId },
    }),
  });

  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !sessionId) return;
    restored.current = true;
    fetch(`/api/sessions/${sessionId}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { messages: RegenUIMessage[] } | null) => {
        if (data && data.messages.length > 0) setMessages(data.messages);
      });
    // setMessages is stable within the AI SDK chat instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, status]);

  const latest = useMemo(() => {
    const result = new Map<LayerId, MapLayerData>();
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.type === "data-map") result.set(part.data.layer, part.data);
      }
    }
    return result;
  }, [messages]);

  const appliedUi = useRef(new Set<string>());
  useEffect(() => {
    if (!mapApi.current) return;
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.type !== "data-ui" || !part.id || appliedUi.current.has(part.id)) continue;
        appliedUi.current.add(part.id);
        const command = part.data;
        if (command.action === "setLayer") mapApi.current.setVisible(command.layer, command.visible);
        else if (command.action === "focusFacility") mapApi.current.focusPoint(command.lon, command.lat, command.label);
        else if (command.action === "highlightExtreme") mapApi.current.highlightExtreme(command.which);
      }
    }
  }, [messages, mapApi, mapEpoch]);

  const painted = useRef(new Map<LayerId, string>());
  useEffect(() => {
    if (!mapApi.current) return;
    for (const [layer, data] of latest) {
      if (data.status !== "ready" || painted.current.get(layer) === data.rev) continue;
      painted.current.set(layer, data.rev);
      // The agent now owns this layer: the dashboard's periodic refresh will
      // stop painting over it. Claimed on emit, not on arrival, so a handle
      // fetch in flight is still protected.
      claimLayer(layer);
      if (data.bbox) mapApi.current.flyToBbox(data.bbox);
      if (data.kind === "inline" && data.geojson) {
        mapApi.current.paint(layer, data.geojson);
      } else if (data.kind === "handle" && data.handle) {
        const revision = data.rev;
        fetch(`/api/layers/${data.handle}`)
          .then((response) => (response.ok ? response.json() : null))
          .then((geojson: FeatureCollection | null) => {
            if (geojson && painted.current.get(layer) === revision) mapApi.current?.paint(layer, geojson);
          });
      }
    }
  }, [latest, mapApi, mapEpoch, claimLayer]);

  function submit(text: string) {
    const clean = text.trim();
    if (!clean || status !== "ready") return;
    void sendMessage({ text: clean });
    setInput("");
  }

  return (
    <div className="chat-root">
      <div className="chat-scroll" ref={scrollRef}>
        {messages.length === 0 && (
          <div className="chat-welcome">
            <span className="chat-welcome-icon"><Sparkles /></span>
            <h3>Ask the operation, not the map.</h3>
            <p>I recall institutional lane knowledge, inspect live disruptions, and propose bounded actions with evidence.</p>
            <div className="prompt-list">
              {suggestedPrompts.map((prompt) => (
                <button key={prompt} type="button" onClick={() => submit(prompt)} disabled={status !== "ready"}>
                  {prompt}<span>↗</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message) => (
          <article key={message.id} className="chat-message" data-role={message.role}>
            <span className="chat-role">{message.role === "user" ? "You" : "LaneMemory"}</span>
            <div className="chat-message-body">
              {message.parts.map((part, index) => {
                if (part.type === "text") {
                  return <p key={index} className="chat-text">{part.text}</p>;
                }

                if (part.type === "data-map") {
                  return (
                    <Badge key={index} variant="default" className="chat-data-badge">
                      {part.data.status === "loading" ? <LoaderCircle className="spin" /> : <Check />}
                      {part.data.label}
                    </Badge>
                  );
                }

                if (part.type === "data-race") {
                  const race = part.data;
                  const actors = [...new Set(race.events.map((event) => event.actor))];
                  return (
                    <div key={index} className="chat-race-card">
                      <div className="chat-card-kicker"><Database /> Slot race · SERIALIZABLE</div>
                      {actors.map((actor) => (
                        <div key={actor} className="chat-race-lane">
                          <strong>{actor}</strong>
                          <div>
                            {race.events.filter((event) => event.actor === actor).map((event, eventIndex) => (
                              <span key={eventIndex} data-step={event.step} title={event.detail}>{event.step}</span>
                            ))}
                          </div>
                        </div>
                      ))}
                      {race.outcome && (
                        <p><strong>{race.outcome.winner}</strong> holds the window. {race.outcome.refused} was refused by CockroachDB.</p>
                      )}
                    </div>
                  );
                }

                if (part.type === "data-approval") {
                  const approval = part.data;
                  return (
                    <div key={index} className="chat-approval-card">
                      <div className="chat-card-kicker"><ShieldCheck /> Human approval required</div>
                      <h4>{approval.carrier} · {approval.subject}</h4>
                      <p>{approval.detail}</p>
                      <div className="approval-evidence">
                        {approval.citedEvents.map((event, eventIndex) => (
                          <span key={`event-${eventIndex}`}><b>Live · {event.roadway}</b>{event.description.slice(0, 110)}</span>
                        ))}
                        {approval.citedMemories.map((memory, memoryIndex) => (
                          <span key={`memory-${memoryIndex}`}><b>{memory.kind.replaceAll("_", " ")}</b>{memory.text}</span>
                        ))}
                      </div>
                      <Button
                        variant="accent"
                        size="sm"
                        onClick={() => submit(`Approved — reroute ${approval.carrier} (${approval.subject}).`)}
                        disabled={status !== "ready"}
                      >
                        <ShieldCheck /> Approve reroute
                      </Button>
                    </div>
                  );
                }

                if (part.type.startsWith("tool-")) {
                  const tool = part as { type: string; state?: string };
                  const done = tool.state === "output-available";
                  const failed = tool.state === "output-error";
                  return (
                    <span key={index} className={cn("chat-tool-chip", failed && "is-failed", !done && !failed && "is-running")}>
                      {failed ? <X /> : done ? <Check /> : <LoaderCircle className="spin" />}
                      {part.type.slice(5).replaceAll("_", " ")}
                    </span>
                  );
                }

                return null;
              })}
            </div>
          </article>
        ))}

        {(status === "submitted" || status === "streaming") && (
          <div className="chat-thinking" role="status"><LoaderCircle className="spin" /> Reading the operation…</div>
        )}
      </div>

      <form
        className="chat-composer"
        data-status={status}
        onSubmit={(event) => {
          event.preventDefault();
          submit(input);
        }}
      >
        <label htmlFor="lane-copilot-input" className="sr-only">Ask LaneMemory</label>
        <textarea
          id="lane-copilot-input"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit(input);
            }
          }}
          placeholder="Ask about an exposed load, site, or dock…"
          rows={2}
        />
        <Button type="submit" size="icon" disabled={status !== "ready" || !input.trim()} aria-label="Send message">
          <Send />
        </Button>
        <span className="chat-memory-note"><Database /> Transcript stored in CockroachDB</span>
      </form>
    </div>
  );
}
