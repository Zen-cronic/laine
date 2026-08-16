import type { PoolClient } from "pg";
import { db } from "./db";

// The dock-booking interlock. A booking holds one dock for a time window.
// Booking is one SERIALIZABLE transaction: probe the dock for overlapping
// active windows, insert the booking + the sealed decision, commit. Two
// concurrent bookings with overlapping windows are textbook write skew — each
// probe sees nothing, each insert would violate the one-carrier-per-dock-window
// invariant. CockroachDB's serializable isolation makes the loser's commit fail
// with SQLSTATE 40001; the retry then SEES the winner's row and returns a clean
// business refusal naming the carrier that holds the window.
//
// Deliberately NO SELECT FOR UPDATE: pessimistic locking would serialize the
// race invisibly (blocking). Optimistic execution makes the isolation engine's
// intervention observable — which is the point of the demo and the trust
// argument: the refusal comes from the database, not from application luck.
// The probe reads the dock_bookings_probe (dock_id, window_start) index span
// that a rival booking writes into — that overlap IS the interlock.

export type BookingRequest = {
  dockId: string;
  carrier: string;
  windowStart: Date;
  windowEnd: Date;
  sessionId?: string;
  decision: { summary: string; evidence: Record<string, unknown>; approvedBy?: string };
};

export type BookingEvent = {
  at: string; // ISO timestamp
  carrier: string;
  step:
    | "begin"
    | "probe-clear"
    | "conflict-found"
    | "inserted"
    | "committed"
    | "retry-40001"
    | "refused";
  detail?: string;
};

export type BookingResult =
  | { booked: true; bookingId: string; events: BookingEvent[] }
  | { booked: false; conflictingCarrier: string | null; events: BookingEvent[] };

const MAX_RETRIES = 3;

export async function bookDock(
  req: BookingRequest,
  opts: {
    client?: PoolClient; // dedicated client = dedicated CRDB session (the race needs two)
    onEvent?: (e: BookingEvent) => void;
    // Test/demo hook: awaited after the probe, before the inserts — lets a race
    // harness hold both transactions past the conflict check simultaneously.
    afterProbe?: () => Promise<void>;
  } = {},
): Promise<BookingResult> {
  const client = opts.client ?? (await db.connect());
  const ownClient = !opts.client;
  const events: BookingEvent[] = [];
  const emit = (step: BookingEvent["step"], detail?: string) => {
    const e = { at: new Date().toISOString(), carrier: req.carrier, step, detail };
    events.push(e);
    opts.onEvent?.(e);
  };

  try {
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
        emit("begin", attempt > 1 ? `attempt ${attempt}` : undefined);

        const { rows: conflicts } = await client.query<{ carrier: string }>(
          `SELECT DISTINCT carrier
           FROM dock_bookings@dock_bookings_probe
           WHERE dock_id = $1
             AND status = 'active'
             AND window_start < $3 AND window_end > $2`,
          [req.dockId, req.windowStart, req.windowEnd],
        );

        if (conflicts.length > 0) {
          // Signal the barrier before returning. A racer whose probe found a
          // conflict is still a participant: if it leaves without signalling,
          // a barrier waiting on both would strand its sibling inside an open
          // transaction, holding a pooled client until the request dies.
          await opts.afterProbe?.();
          await client.query("ROLLBACK");
          emit("refused", `dock window held by ${conflicts[0].carrier}`);
          return { booked: false, conflictingCarrier: conflicts[0].carrier, events };
        }
        emit("probe-clear", "dock window free");

        await opts.afterProbe?.();

        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO dock_bookings (dock_id, carrier, window_start, window_end, session_id)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [req.dockId, req.carrier, req.windowStart, req.windowEnd, req.sessionId ?? null],
        );
        const bookingId = rows[0].id;
        // Seal the decision in the SAME transaction: a booking can never exist
        // without its evidence, nor a booking decision without its booking.
        await client.query(
          `INSERT INTO decisions (session_id, kind, summary, evidence, booking_id, approved_by)
           VALUES ($1, 'booking', $2, $3, $4, $5)`,
          [
            req.sessionId ?? null,
            req.decision.summary,
            JSON.stringify(req.decision.evidence),
            bookingId,
            req.decision.approvedBy ?? null,
          ],
        );
        emit("inserted", `booking ${bookingId.slice(0, 8)}`);

        await client.query("COMMIT");
        emit("committed");
        return { booked: true, bookingId, events };
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        const pgErr = err as { code?: string; message?: string };
        // 40003 is an AMBIGUOUS commit, not a serialization failure: the booking
        // may or may not have landed. Inserting a booking is not idempotent, so
        // replaying it could double-book the dock — surface it instead.
        if (pgErr.code === "40003") {
          emit("refused", "ambiguous commit — booking state unknown, not retried");
          throw err;
        }
        if (pgErr.code === "40001" && attempt < MAX_RETRIES) {
          emit("retry-40001", pgErr.message?.slice(0, 120));
          // Exponential backoff with jitter. Retrying immediately makes N
          // contenders on one dock thrash: only one can commit per round, so
          // the rest burn a probe and abort again. Jitter de-synchronizes them.
          const backoffMs = Math.min(100 * 2 ** (attempt - 1), 2000) + Math.random() * 100;
          await new Promise((r) => setTimeout(r, backoffMs));
          continue; // fresh probe next attempt will SEE the winner's committed row
        }
        throw err;
      }
    }
    throw new Error("unreachable: retry loop exhausted without return");
  } finally {
    if (ownClient) (client as PoolClient).release();
  }
}
