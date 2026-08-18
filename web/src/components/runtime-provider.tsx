"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { LayerId } from "@/ai/types";
import type { MapApi } from "./map";

type Theme = "light" | "dark";

type RuntimeContextValue = {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  copilotOpen: boolean;
  setCopilotOpen: (open: boolean) => void;
  mapApi: React.MutableRefObject<MapApi | null>;
  mapEpoch: number;
  notifyMapReady: () => void;
  // Layer ownership. The dashboard paints a standing operational picture; the
  // agent paints answers. Once the agent has painted a layer it OWNS it, and
  // the dashboard's periodic refresh must not paint over the answer. Without
  // this the 15s poll silently reverts every layer a tool produced.
  claimLayer: (layer: LayerId) => void;
  isAgentOwned: (layer: LayerId) => boolean;
  releaseAgentLayers: () => void;
  claimEpoch: number;
};

const RuntimeContext = createContext<RuntimeContextValue | null>(null);

export function RuntimeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>("dark");
  const [copilotOpen, setCopilotOpen] = useState(false);
  const mapApi = useRef<MapApi | null>(null);
  const [mapEpoch, setMapEpoch] = useState(0);
  const agentLayers = useRef<Set<LayerId>>(new Set());
  const [claimEpoch, setClaimEpoch] = useState(0);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
  }, []);

  const notifyMapReady = useCallback(() => setMapEpoch((value) => value + 1), []);

  const claimLayer = useCallback((layer: LayerId) => {
    if (agentLayers.current.has(layer)) return;
    agentLayers.current.add(layer);
    setClaimEpoch((value) => value + 1);
  }, []);

  const isAgentOwned = useCallback((layer: LayerId) => agentLayers.current.has(layer), []);

  const releaseAgentLayers = useCallback(() => {
    if (agentLayers.current.size === 0) return;
    agentLayers.current = new Set();
    setClaimEpoch((value) => value + 1);
  }, []);

  const value = useMemo(
    () => ({
      theme, setTheme, copilotOpen, setCopilotOpen, mapApi, mapEpoch, notifyMapReady,
      claimLayer, isAgentOwned, releaseAgentLayers, claimEpoch,
    }),
    [theme, setTheme, copilotOpen, mapEpoch, notifyMapReady, claimLayer, isAgentOwned, releaseAgentLayers, claimEpoch],
  );

  return <RuntimeContext.Provider value={value}>{children}</RuntimeContext.Provider>;
}

export function useRuntime() {
  const value = useContext(RuntimeContext);
  if (!value) throw new Error("useRuntime must be used within RuntimeProvider");
  return value;
}
