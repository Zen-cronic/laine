"use client";

import { OperationsProvider } from "./operations-provider";
import { RuntimeProvider } from "./runtime-provider";

export default function Providers({ children }: { children: React.ReactNode }) {
  return (
    <RuntimeProvider>
      <OperationsProvider>{children}</OperationsProvider>
    </RuntimeProvider>
  );
}
