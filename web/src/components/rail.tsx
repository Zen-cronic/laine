"use client";

import { useEffect, useRef, useState } from "react";

type Stats = { memories: number; clearances: number; decisions: number };

// Diegetic rail: the CockroachDB memory layer, persistently visible. Counts
// poll the database and pulse on change — the video's footage mandate anchor.
export default function Rail() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [pulse, setPulse] = useState(false);
  const prev = useRef<Stats | null>(null);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch("/api/stats");
        if (!res.ok || !alive) return;
        const next = (await res.json()) as Stats;
        if (prev.current && JSON.stringify(prev.current) !== JSON.stringify(next)) {
          setPulse(true);
          setTimeout(() => alive && setPulse(false), 900);
        }
        prev.current = next;
        setStats(next);
      } catch {
        /* rail is decoration; never break the app */
      }
    };
    tick();
    const id = setInterval(tick, 2500);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return (
    <div
      className={`pointer-events-none absolute bottom-4 left-4 z-10 rounded-md border px-3 py-1.5 font-mono text-[11px] backdrop-blur transition-colors duration-500 ${
        pulse ? "border-cyan-400 bg-cyan-950/80 text-cyan-200" : "border-zinc-700 bg-zinc-950/80 text-zinc-400"
      }`}
    >
      CockroachDB memory layer · C-SPANN vector search · ST_DWithin · SERIALIZABLE
      {stats && (
        <>
          {" — "}
          <span className="text-amber-300">{stats.memories} memories</span> ·{" "}
          <span className="text-yellow-300">{stats.clearances} clearances</span> ·{" "}
          <span className="text-emerald-300">{stats.decisions} decisions</span>
        </>
      )}
    </div>
  );
}
