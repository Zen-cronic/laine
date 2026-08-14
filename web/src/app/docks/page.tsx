"use client";

import type { CSSProperties } from "react";
import { useState } from "react";
import {
  ArrowRight,
  CalendarClock,
  Check,
  Database,
  Play,
  ShieldX,
  Sparkles,
  Warehouse,
} from "lucide-react";
import { DataState } from "@/components/data-state";
import { useOperations } from "@/components/operations-provider";
import PageHeader from "@/components/page-header";
import { useRuntime } from "@/components/runtime-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatClock } from "@/lib/operations";
import { cn } from "@/lib/utils";

const hours = [8, 10, 12, 14, 16, 18];

function timelinePosition(startValue: string, endValue: string) {
  const startDate = new Date(startValue);
  const endDate = new Date(endValue);
  const startHour = startDate.getHours() + startDate.getMinutes() / 60;
  const endHour = endDate.getHours() + endDate.getMinutes() / 60;
  const start = Math.max(0, Math.min(10, startHour - 8));
  const span = Math.max(0.65, Math.min(10 - start, endHour - startHour));
  return { "--booking-start": start, "--booking-span": span } as CSSProperties;
}

export default function DocksPage() {
  const { data } = useOperations();
  const { setCopilotOpen } = useRuntime();
  const demoFacilities = data?.facilities.filter((facility) => facility.category === "demo_dc") ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = demoFacilities.find((facility) => facility.id === selectedId) ?? demoFacilities[0] ?? null;
  const bookings = data?.bookings.filter((booking) => booking.facility === selected?.name) ?? [];
  const dockNames = Array.from({ length: Math.max(4, selected?.docks ?? 0) }, (_, index) => `Dock ${index + 1}`);

  return (
    <DataState>
      <div className="page-stack docks-page">
        <PageHeader
          eyebrow="Dock-booking memory · SERIALIZABLE isolation"
          title="One window. One holder. No split-brain booking."
          description="The booking ledger is operational memory: every window is granted with recalled site evidence, and overlapping races are settled by the database."
          actions={<Button onClick={() => setCopilotOpen(true)}><Sparkles /> Coordinate a slot</Button>}
        />

        <div className="dock-facility-switcher" role="tablist" aria-label="Exercise distribution centres">
          {demoFacilities.map((facility) => (
            <button
              key={facility.id}
              type="button"
              role="tab"
              aria-selected={selected?.id === facility.id}
              className={cn(selected?.id === facility.id && "is-active")}
              onClick={() => setSelectedId(facility.id)}
            >
              <span><Warehouse /></span>
              <span><strong>{facility.name ?? "Exercise DC"}</strong><small>{facility.docks} docks · {facility.activeBookings} held</small></span>
            </button>
          ))}
        </div>

        <div className="docks-primary-grid">
          <section className="panel-card dock-schedule-panel" aria-labelledby="dock-schedule-title">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Today · America/Toronto</span>
                <h2 id="dock-schedule-title">{selected?.name ?? "Dock schedule"}</h2>
              </div>
              <Badge variant="neutral"><CalendarClock /> {bookings.length} active</Badge>
            </div>

            <div className="dock-timeline">
              <div className="dock-time-header">
                <span />
                {hours.map((hour) => <time key={hour}>{String(hour).padStart(2, "0")}:00</time>)}
              </div>
              {dockNames.map((dock) => {
                const dockBookings = bookings.filter((booking) => booking.dock === dock);
                return (
                  <div className="dock-lane" key={dock}>
                    <strong>{dock}</strong>
                    <div className="dock-track">
                      {dockBookings.map((booking) => (
                        <button key={booking.id} type="button" className="booking-block" style={timelinePosition(booking.windowStart, booking.windowEnd)} title={`${booking.carrier}: ${formatClock(booking.windowStart)}–${formatClock(booking.windowEnd)}`}>
                          <span>{booking.carrier}</span>
                          <small>{formatClock(booking.windowStart)}–{formatClock(booking.windowEnd)}</small>
                        </button>
                      ))}
                      {dockBookings.length === 0 && <span className="dock-open-label">Open</span>}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="dock-schedule-footer">
              <span><i /> Open capacity</span>
              <span><i /> Held window</span>
              <p>Exercise docks · booking state stored in CockroachDB</p>
            </div>
          </section>

          <aside className="panel-card race-panel" aria-labelledby="race-title">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Concurrency proof</span>
                <h2 id="race-title">The Slot Race</h2>
              </div>
              <Badge variant="warning">2 concurrent sessions</Badge>
            </div>
            <p className="race-intro">Two carrier agents cross the overlap probe before either writes. CockroachDB decides which transaction survives.</p>

            <div className="race-diagram">
              <div className="race-actor">
                <span className="race-actor-name">Carrier A</span>
                <div className="race-steps">
                  <span><Check /> Probe clear</span><ArrowRight />
                  <span><Database /> Insert</span><ArrowRight />
                  <span className="is-commit"><Check /> Commit</span>
                </div>
              </div>
              <div className="race-divider"><span>SERIALIZABLE</span></div>
              <div className="race-actor">
                <span className="race-actor-name">Carrier B</span>
                <div className="race-steps">
                  <span><Check /> Probe clear</span><ArrowRight />
                  <span><Database /> Insert</span><ArrowRight />
                  <span className="is-refused"><ShieldX /> 40001</span>
                </div>
              </div>
            </div>

            <div className="race-outcome">
              <Database />
              <div><strong>The database is the interlock.</strong><p>The loser retries, sees the committed overlap, and is refused. Application timing cannot double-book the dock.</p></div>
            </div>

            <Button variant="accent" onClick={() => setCopilotOpen(true)}><Play /> Run the live race</Button>
          </aside>
        </div>

        <section className="panel-card booking-ledger-panel" aria-labelledby="booking-ledger-title">
          <div className="panel-heading">
            <div><span className="panel-kicker">Durable capacity memory</span><h2 id="booking-ledger-title">Active booking ledger</h2></div>
            <Badge variant="success">CockroachDB source of truth</Badge>
          </div>
          <div className="booking-ledger-list">
            {data?.bookings.length ? data.bookings.map((booking) => (
              <div key={booking.id} className="booking-ledger-row">
                <span className="booking-ledger-icon"><CalendarClock /></span>
                <span><small>Carrier</small><strong>{booking.carrier}</strong></span>
                <span><small>Facility</small><strong>{booking.facility ?? "Exercise DC"} · {booking.dock}</strong></span>
                <span><small>Window</small><strong>{formatClock(booking.windowStart)}–{formatClock(booking.windowEnd)}</strong></span>
                <Badge variant="success">Active</Badge>
              </div>
            )) : (
              <div className="empty-inline"><CalendarClock /><span>No active windows. Run the Slot Race to create one.</span></div>
            )}
          </div>
        </section>
      </div>
    </DataState>
  );
}
