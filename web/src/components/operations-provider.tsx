"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { OperationsSnapshot } from "@/lib/operations";

type OperationsContextValue = {
  data: OperationsSnapshot | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
};

const OperationsContext = createContext<OperationsContextValue | null>(null);

export function OperationsProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<OperationsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      // Pass the chat session so the Memory view reflects both scopes the agent
      // recalls from: institutional memory and what this session taught it.
      const sessionId = typeof window === "undefined" ? null : localStorage.getItem("lane-session");
      const response = await fetch(
        sessionId ? `/api/operations?sessionId=${encodeURIComponent(sessionId)}` : "/api/operations",
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error("Operations data is temporarily unavailable");
      setData((await response.json()) as OperationsSnapshot);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Operations data is temporarily unavailable");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => void refresh(), 0);
    const id = window.setInterval(() => void refresh(), 15_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(id);
    };
  }, [refresh]);

  const value = useMemo(() => ({ data, loading, error, refresh }), [data, loading, error, refresh]);
  return <OperationsContext.Provider value={value}>{children}</OperationsContext.Provider>;
}

export function useOperations() {
  const value = useContext(OperationsContext);
  if (!value) throw new Error("useOperations must be used within OperationsProvider");
  return value;
}
