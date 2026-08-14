"use client";

import { useRef } from "react";
import Chat from "../components/chat";
import MapView, { type MapApi } from "../components/map";
import Rail from "../components/rail";

export default function Home() {
  const mapApi = useRef<MapApi | null>(null);

  return (
    <main className="relative h-dvh w-dvw overflow-hidden bg-zinc-950">
      <MapView apiRef={mapApi} center={{ lon: -79.38, lat: 43.65 }} />
      <Rail />
      <aside className="absolute right-4 top-4 bottom-4 flex w-96 flex-col rounded-xl border border-zinc-800 bg-zinc-950/85 p-4 backdrop-blur">
        <h1 className="mb-1 text-sm font-semibold tracking-wide text-zinc-300">
          lane memory <span className="font-normal text-zinc-500">· CockroachDB</span>
        </h1>
        <p className="mb-2 text-[11px] text-zinc-500">
          Simulated fleet exercise over real GTA facilities and live Ontario 511 road events.
        </p>
        <Chat mapApi={mapApi} />
      </aside>
    </main>
  );
}
