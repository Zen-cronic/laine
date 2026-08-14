"use client";

import { AlertTriangle, DatabaseZap, RefreshCw } from "lucide-react";
import { useOperations } from "./operations-provider";
import { Button } from "./ui/button";

export function DataState({ children }: { children: React.ReactNode }) {
  const { data, loading, error, refresh } = useOperations();

  if (loading && !data) {
    return (
      <div className="data-state" role="status">
        <DatabaseZap className="data-state-icon is-loading" />
        <h2>Connecting the operations memory</h2>
        <p>Loading live events, exercise shipments, and the decision journal from CockroachDB.</p>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="data-state" role="alert">
        <AlertTriangle className="data-state-icon is-error" />
        <h2>Operations memory is unavailable</h2>
        <p>{error}. Confirm the CockroachDB connection and try again.</p>
        <Button variant="outline" onClick={() => void refresh()}><RefreshCw /> Retry connection</Button>
      </div>
    );
  }

  return children;
}
