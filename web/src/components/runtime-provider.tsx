"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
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
};

const RuntimeContext = createContext<RuntimeContextValue | null>(null);

export function RuntimeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>("dark");
  const [copilotOpen, setCopilotOpen] = useState(false);
  const mapApi = useRef<MapApi | null>(null);
  const [mapEpoch, setMapEpoch] = useState(0);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
  }, []);

  const notifyMapReady = useCallback(() => setMapEpoch((value) => value + 1), []);

  const value = useMemo(
    () => ({ theme, setTheme, copilotOpen, setCopilotOpen, mapApi, mapEpoch, notifyMapReady }),
    [theme, setTheme, copilotOpen, mapEpoch, notifyMapReady],
  );

  return <RuntimeContext.Provider value={value}>{children}</RuntimeContext.Provider>;
}

export function useRuntime() {
  const value = useContext(RuntimeContext);
  if (!value) throw new Error("useRuntime must be used within RuntimeProvider");
  return value;
}
