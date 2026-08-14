"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  BrainCircuit,
  DatabaseZap,
  LayoutDashboard,
  Menu,
  Moon,
  PackageSearch,
  PanelRightClose,
  PanelRightOpen,
  Radio,
  Route,
  Sun,
  Warehouse,
  X,
} from "lucide-react";
import Chat from "./chat";
import { useOperations } from "./operations-provider";
import { useRuntime } from "./runtime-provider";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { formatRelative } from "@/lib/operations";
import { cn } from "@/lib/utils";

const navigation = [
  { href: "/", label: "Network map", icon: Route },
  { href: "/command", label: "Command", icon: LayoutDashboard },
  { href: "/shipments", label: "Shipments", icon: PackageSearch },
  { href: "/docks", label: "Docks", icon: Warehouse },
  { href: "/memory", label: "Memory", icon: BrainCircuit },
];

const pageTitles: Record<string, { eyebrow: string; title: string }> = {
  "/": { eyebrow: "CockroachDB spatial intelligence", title: "Network map" },
  "/command": { eyebrow: "GTA operations", title: "Command" },
  "/network": { eyebrow: "CockroachDB spatial intelligence", title: "Network map" },
  "/shipments": { eyebrow: "Exercise fleet", title: "Shipments" },
  "/docks": { eyebrow: "Transactional capacity", title: "Docks" },
  "/memory": { eyebrow: "CockroachDB system of record", title: "Memory" },
};

function LaneMark() {
  return (
    <svg viewBox="0 0 36 36" aria-hidden="true" className="lane-mark">
      <path d="M8 29 17.4 7h5.2L13 29H8Z" />
      <path d="M18.5 29 23 18.5 28 29h-9.5Z" className="lane-mark-accent" />
    </svg>
  );
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { data, loading, error } = useOperations();
  const { theme, setTheme, copilotOpen, setCopilotOpen } = useRuntime();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const page = pageTitles[pathname] ?? pageTitles["/"];

  return (
    <div className="app-shell" data-copilot-open={copilotOpen ? "true" : "false"}>
      <aside className={cn("app-sidebar", mobileNavOpen && "is-mobile-open")} aria-label="Primary navigation">
        <div className="brand-row">
          <LaneMark />
          <div className="brand-copy">
            <span>LaneMemory</span>
            <small>Freight intelligence</small>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="mobile-nav-close"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
          >
            <X />
          </Button>
        </div>

        <nav className="sidebar-nav">
          <span className="nav-section-label">Workspace</span>
          {navigation.map((item) => {
            const active = pathname === item.href;
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn("nav-link", active && "is-active")}
                aria-current={active ? "page" : undefined}
                onClick={() => setMobileNavOpen(false)}
              >
                <Icon />
                <span>{item.label}</span>
                {item.href === "/shipments" && data && data.shipments.filter((shipment) => shipment.risk).length > 0 && (
                  <span className="nav-count">{data.shipments.filter((shipment) => shipment.risk).length}</span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="sidebar-source-card">
          <div className="source-card-title">
            <DatabaseZap />
            <span>CockroachDB memory</span>
            <i className={error ? "health-dot is-error" : "health-dot"} />
          </div>
          <div className="source-metrics">
            <span><strong>{data?.stats.memories ?? "—"}</strong> memories</span>
            <span><strong>{data?.stats.decisions ?? "—"}</strong> decisions</span>
          </div>
          <small>{error ? "Connection unavailable" : loading ? "Connecting…" : "Healthy · live system of record"}</small>
        </div>
      </aside>

      {mobileNavOpen && <button className="mobile-nav-scrim" onClick={() => setMobileNavOpen(false)} aria-label="Close navigation" />}

      <section className="app-workspace">
        <header className="app-topbar">
          <div className="topbar-title-group">
            <Button variant="ghost" size="icon" className="mobile-menu-button" onClick={() => setMobileNavOpen(true)} aria-label="Open navigation">
              <Menu />
            </Button>
            <div>
              <span>{page.eyebrow}</span>
              <strong>{page.title}</strong>
            </div>
          </div>

          <div className="topbar-actions">
            <Badge variant="neutral" className="source-badge">
              <Radio className="source-badge-icon" /> Ontario 511 · {formatRelative(data?.liveFetchedAt ?? null)}
            </Badge>
            <Badge variant="warning" className="exercise-badge">Exercise fleet</Badge>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              aria-label={`Use ${theme === "dark" ? "light" : "dark"} theme`}
            >
              {theme === "dark" ? <Sun /> : <Moon />}
            </Button>
            <Button variant={copilotOpen ? "secondary" : "default"} onClick={() => setCopilotOpen(!copilotOpen)}>
              {copilotOpen ? <PanelRightClose /> : <PanelRightOpen />}
              <span className="ask-label">{copilotOpen ? "Close copilot" : "Ask LaneMemory"}</span>
            </Button>
          </div>
        </header>

        <main className="app-content">{children}</main>
      </section>

      <aside className="copilot-panel" aria-label="LaneMemory copilot" aria-hidden={!copilotOpen}>
        <div className="copilot-heading">
          <div>
            <span className="copilot-kicker">Persistent workspace</span>
            <h2>LaneMemory copilot</h2>
          </div>
          <Button variant="ghost" size="icon" onClick={() => setCopilotOpen(false)} aria-label="Close copilot">
            <PanelRightClose />
          </Button>
        </div>
        <div className="copilot-context">
          <span><i /> CockroachDB memory connected</span>
          <span>{data?.stats.memories ?? "—"} recalled facts</span>
        </div>
        <Chat />
      </aside>
    </div>
  );
}
