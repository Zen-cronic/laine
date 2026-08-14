"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import type { FeatureCollection } from "geojson";
import type { LayerId, MapLayerData, RegenUIMessage } from "../ai/types";
import type { MapApi } from "./map";

function getSessionId() {
  if (typeof window === "undefined") return "";
  let id = localStorage.getItem("regen-session");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("regen-session", id);
  }
  return id;
}

export default function Chat({ mapApi }: { mapApi: React.MutableRefObject<MapApi | null> }) {
  const [input, setInput] = useState("");
  const [sessionId] = useState(getSessionId);
  const { messages, sendMessage, status, setMessages } = useChat<RegenUIMessage>({
    transport: new DefaultChatTransport({
      api: "/api/chat",
      body: { sessionId },
    }),
  });

  // Restore the durable transcript from CockroachDB. Its data-map parts flow
  // through the same paint effect below — the map rebuilds itself from memory.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !sessionId) return;
    restored.current = true;
    fetch(`/api/sessions/${sessionId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { messages: RegenUIMessage[] } | null) => {
        if (data && data.messages.length > 0) setMessages(data.messages);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Last-write-wins per layer across the whole conversation. `rev` is the paint
  // dedup key: row counts repeat (picks is always 3), so keying a repaint on
  // rowCount silently drops the second emission — a rev never repeats.
  const latest = useMemo(() => {
    const m = new Map<LayerId, MapLayerData>();
    for (const msg of messages)
      for (const part of msg.parts)
        if (part.type === "data-map") m.set(part.data.layer, part.data);
    return m;
  }, [messages]);

  // One-shot UI commands (data-ui parts carry a fresh UUID id each): apply once.
  const appliedUi = useRef(new Set<string>());
  useEffect(() => {
    for (const msg of messages)
      for (const part of msg.parts) {
        if (part.type !== "data-ui" || !part.id || appliedUi.current.has(part.id)) continue;
        appliedUi.current.add(part.id);
        const cmd = part.data;
        if (cmd.action === "setLayer") mapApi.current?.setVisible(cmd.layer, cmd.visible);
        else if (cmd.action === "focusAsset") mapApi.current?.focusPoint(cmd.lon, cmd.lat, cmd.label);
        else if (cmd.action === "highlightExtreme") mapApi.current?.highlightExtreme(cmd.which);
      }
  }, [messages, mapApi]);

  const painted = useRef(new Map<LayerId, string>());
  useEffect(() => {
    for (const [layer, data] of latest) {
      if (data.status !== "ready" || painted.current.get(layer) === data.rev) continue;
      painted.current.set(layer, data.rev);
      if (data.bbox) mapApi.current?.flyToBbox(data.bbox);
      if (data.kind === "inline" && data.geojson) {
        mapApi.current?.paint(layer, data.geojson);
      } else if (data.kind === "handle" && data.handle) {
        const rev = data.rev;
        fetch(`/api/layers/${data.handle}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((geojson: FeatureCollection | null) => {
            // Only paint if this rev is still the latest for the layer.
            if (geojson && painted.current.get(layer) === rev)
              mapApi.current?.paint(layer, geojson);
          });
      }
    }
  }, [latest, mapApi]);

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.map((msg) => (
          <div key={msg.id} className="text-sm">
            <span className="mr-2 font-mono text-xs uppercase text-zinc-500">
              {msg.role === "user" ? "you" : "agent"}
            </span>
            {msg.parts.map((part, i) => {
              if (part.type === "text")
                return (
                  <span key={i} className="whitespace-pre-wrap text-zinc-200">
                    {part.text}
                  </span>
                );
              if (part.type === "data-map")
                return (
                  <span
                    key={i}
                    className="mr-1 inline-block rounded bg-cyan-950 px-2 py-0.5 text-xs text-cyan-300"
                  >
                    {part.data.status === "loading" ? "⋯ " : "◆ "}
                    {part.data.label}
                  </span>
                );
              if (part.type === "data-race") {
                const r = part.data;
                return (
                  <div key={i} className="my-2 rounded-md border border-zinc-700 bg-zinc-900/80 p-2 text-xs">
                    <div className="mb-1 font-mono text-[10px] uppercase tracking-wide text-zinc-400">
                      Interlock race · SERIALIZABLE {r.status === "running" ? "· running…" : ""}
                    </div>
                    {(["Crew 7 (North)", "Crew 12 (South)"] as const).map((crew) => (
                      <div key={crew} className="mb-1">
                        <span className="font-mono text-[10px] text-zinc-500">{crew}</span>
                        <div className="flex flex-wrap gap-1">
                          {r.events
                            .filter((e) => e.crew === crew)
                            .map((e, j) => (
                              <span
                                key={j}
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                  e.step === "retry-40001"
                                    ? "bg-red-950 text-red-300"
                                    : e.step === "committed"
                                      ? "bg-emerald-950 text-emerald-300"
                                      : e.step === "refused"
                                        ? "bg-amber-950 text-amber-300"
                                        : "bg-zinc-800 text-zinc-300"
                                }`}
                                title={e.detail}
                              >
                                {e.step}
                              </span>
                            ))}
                        </div>
                      </div>
                    ))}
                    {r.outcome && (
                      <div className="mt-1 text-zinc-300">
                        <span className="text-emerald-400">{r.outcome.winner}</span> holds the clearance ·{" "}
                        <span className="text-amber-400">{r.outcome.refused}</span> refused by the database
                      </div>
                    )}
                  </div>
                );
              }
              if (part.type === "data-approval") {
                const a = part.data;
                return (
                  <div key={i} className="my-2 rounded-md border border-cyan-800 bg-cyan-950/40 p-2 text-xs">
                    <div className="mb-1 font-mono text-[10px] uppercase tracking-wide text-cyan-400">
                      Dispatch proposal — needs your approval
                    </div>
                    <div className="text-zinc-200">
                      {a.crew} → <strong>{a.clusterLabel}</strong> · {a.outageCount} open outages
                      {a.driveMinutes ? ` · ~${a.driveMinutes} min drive` : ""}
                    </div>
                    {a.citedMemories.length > 0 && (
                      <ul className="mt-1 space-y-0.5 text-zinc-400">
                        {a.citedMemories.map((m, j) => (
                          <li key={j}>
                            <span className="text-amber-400">[{m.kind}]</span> {m.text}
                          </li>
                        ))}
                      </ul>
                    )}
                    <button
                      className="mt-2 rounded bg-cyan-700 px-3 py-1 text-xs font-medium text-white hover:bg-cyan-600"
                      onClick={() =>
                        sendMessage({
                          text: `Approved — dispatch ${a.crew} to ${a.clusterLabel}.`,
                        })
                      }
                    >
                      Approve dispatch
                    </button>
                  </div>
                );
              }
              if (part.type === "data-trend")
                return (
                  <span
                    key={i}
                    className="mr-1 inline-block rounded bg-indigo-950 px-2 py-0.5 text-xs text-indigo-300"
                  >
                    {part.data.verdict === "rising" ? "▲" : part.data.verdict === "saturating" ? "◆" : "▬"}{" "}
                    {part.data.category.replace(/_/g, " ")} {part.data.first}→{part.data.last} (
                    {part.data.pctChange > 0 ? "+" : ""}
                    {part.data.pctChange}%) {part.data.verdict}
                  </span>
                );
              if (part.type.startsWith("tool-")) {
                const t = part as { type: string; state?: string };
                const done = t.state === "output-available";
                const failed = t.state === "output-error";
                return (
                  <span
                    key={i}
                    className={`mr-1 inline-block rounded px-2 py-0.5 font-mono text-xs ${
                      failed
                        ? "bg-red-950 text-red-300"
                        : done
                          ? "bg-zinc-800 text-zinc-400"
                          : "animate-pulse bg-zinc-800 text-zinc-200"
                    }`}
                  >
                    {failed ? "✕" : done ? "✓" : "▸"} {part.type.slice(5)}
                  </span>
                );
              }
              return null;
            })}
          </div>
        ))}
        {status === "submitted" && (
          <div className="text-xs text-zinc-500">thinking…</div>
        )}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!input.trim()) return;
          sendMessage({ text: input });
          setInput("");
        }}
        className="flex gap-2"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Storm just hit Toronto — what do we know?"
          className="flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-cyan-600"
        />
        <button
          type="submit"
          disabled={status !== "ready"}
          className="rounded-md bg-cyan-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
        >
          Ask
        </button>
      </form>
    </div>
  );
}
