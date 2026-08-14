import { tool } from "ai";
import { z } from "zod";
import { residentsWithin, walkIsochrone } from "./catchment";
import { db } from "./db";
import { emitLayer, emitLoading, type Writer } from "./emit-layer";
import {
  assetsGeoJSON,
  cellCenterOf,
  clearancesGeoJSON,
  crewsForCity,
  crewsGeoJSON,
  findAssetByName,
  GRID_CITIES,
  impactGeoJSON,
  ORG_SESSION,
  outageClusters,
  outagesGeoJSON,
} from "./grid";
import { grantClearance, isolationPointsFor, type GrantEvent } from "./interlock";
import { memoriesGeoJSON, recallMemories, writeMemory } from "./memory";

const cityParam = z.enum(GRID_CITIES).describe("Which city's grid");
const crewParam = z.string().describe("Crew name exactly as a tool returned it");
const assetParam = z
  .string()
  .describe("Asset (substation/feeder) name, as returned by a tool — never invented");

// Asset references are ALWAYS resolved server-side by name lookup —
// model-supplied coordinates are a hallucination surface: re-derive from the
// same query, never thread an id or a coordinate back through the model.
async function resolveAsset(city: string, name: string) {
  const a = await findAssetByName(city, name);
  if (!a) throw new Error(`no asset matching "${name}" in ${city}`);
  return a;
}

function recallSessions(city: string, sessionId: string) {
  // Personal session memory + the org's institutional site history, one scan.
  return [sessionId, ORG_SESSION[city]];
}

export function buildTools(writer: Writer, ctx: { sessionId: string }) {
  async function emitMemories(city: string) {
    const { geojson, count } = await memoriesGeoJSON(recallSessions(city, ctx.sessionId));
    await emitLayer(writer, {
      layer: "memories",
      label: `${count} site ${count === 1 ? "memory" : "memories"}`,
      geojson,
      rowCount: count,
      sessionId: ctx.sessionId,
    });
  }

  async function emitClearances(city: string) {
    const { geojson, rowCount } = await clearancesGeoJSON(city);
    await emitLayer(writer, {
      layer: "clearances",
      label: `${rowCount} isolation ${rowCount === 1 ? "point" : "points"} under clearance`,
      geojson,
      rowCount,
      sessionId: ctx.sessionId,
    });
  }

  return {
    recall: tool({
      description:
        "Recall memories semantically related to a query — personal session memory AND the org's site history in one CockroachDB vector scan, optionally bounded to the area around a named asset. Call FIRST for any site or dispatch question.",
      inputSchema: z.object({
        city: cityParam,
        query: z.string().describe("What to recall, e.g. 'access constraints and past faults'"),
        nearAsset: assetParam.optional(),
        radiusM: z.number().int().min(200).max(20000).optional(),
      }),
      execute: async ({ city, query, nearAsset, radiusM }) => {
        const loc = nearAsset ? await resolveAsset(city, nearAsset) : undefined;
        const { memories, mode } = await recallMemories(
          recallSessions(city, ctx.sessionId),
          query,
          { lon: loc?.lon, lat: loc?.lat, radiusM: radiusM ?? 2000 },
        );
        await emitMemories(city);
        return {
          mode,
          near: loc?.name,
          memories: memories.map((m) => ({ kind: m.kind, text: m.text })),
        };
      },
    }),

    remember: tool({
      description:
        "Write a durable memory (crew observation, constraint, decision note). If it concerns a named asset, pass atAsset so it lands on the map at that site. Persists across sessions.",
      inputSchema: z.object({
        city: cityParam,
        kind: z.enum(["site_note", "constraint", "preference", "finding"]),
        text: z.string().min(4).describe("The memory, one plain sentence"),
        atAsset: assetParam.optional(),
      }),
      execute: async ({ city, kind, text, atAsset }) => {
        const loc = atAsset ? await resolveAsset(city, atAsset) : undefined;
        const res = await writeMemory(ctx.sessionId, {
          kind,
          text,
          lon: loc?.lon,
          lat: loc?.lat,
        });
        if (!res.ok) return { remembered: false, reason: res.reason };
        if (loc) {
          await db.query("UPDATE memories SET asset_id = $1 WHERE id = $2", [loc.id, res.id]);
          await emitMemories(city);
        }
        return { remembered: true, at: loc?.name ?? null };
      },
    }),

    showAssets: tool({
      description:
        "Paint the city's power infrastructure on the map (real Overture/OSM data) and fly to it. Classes: substation, power_line, cable, power_tower, power_pole, transformer, plant, generator.",
      inputSchema: z.object({
        city: cityParam,
        classes: z.array(z.string()).optional().describe("Default: substations + lines"),
      }),
      execute: async ({ city, classes }) => {
        emitLoading(writer, "assets", "Loading grid assets…");
        const wanted = classes?.length ? classes : ["substation", "power_line", "cable", "transformer"];
        const { geojson, bbox, rowCount } = await assetsGeoJSON(city, wanted);
        await emitLayer(writer, {
          layer: "assets",
          label: `${rowCount} grid assets`,
          geojson,
          rowCount,
          bbox,
          sessionId: ctx.sessionId,
        });
        return { rowCount, classes: wanted };
      },
    }),

    showOutages: tool({
      description:
        "Paint open outage reports and summarize them as feeder clusters (simulated storm exercise over real infrastructure). Call early in any storm conversation.",
      inputSchema: z.object({ city: cityParam }),
      execute: async ({ city }) => {
        emitLoading(writer, "outages", "Pulling outage reports…");
        const { geojson, rowCount } = await outagesGeoJSON(city);
        await emitLayer(writer, {
          layer: "outages",
          label: `${rowCount} open outage reports`,
          geojson,
          rowCount,
          sessionId: ctx.sessionId,
        });
        const clusters = await outageClusters(city);
        return {
          openReports: rowCount,
          clusters: clusters.map((c) => ({
            feeder: c.feeder,
            outages: Number(c.outages),
            residentsAffected: c.residents != null ? Number(c.residents) : null,
            criticalFacilities: Number(c.hospitals),
            locality: c.locality,
          })),
        };
      },
    }),

    scoreImpact: tool({
      description:
        "Score and paint the impact of open outages per cell (residents affected, critical-facility boost). Call after showOutages to prioritize.",
      inputSchema: z.object({ city: cityParam }),
      execute: async ({ city }) => {
        emitLoading(writer, "impact", "Scoring impact…");
        const { geojson, rowCount } = await impactGeoJSON(city);
        await emitLayer(writer, {
          layer: "impact",
          label: `${rowCount} cells affected`,
          geojson,
          rowCount,
          sessionId: ctx.sessionId,
        });
        const clusters = await outageClusters(city);
        return {
          affectedCells: rowCount,
          ranked: clusters.map((c, i) => ({
            rank: i + 1,
            feeder: c.feeder,
            impact: Number(c.impact),
            residentsAffected: c.residents != null ? Number(c.residents) : null,
            locality: c.locality,
          })),
        };
      },
    }),

    crewReach: tool({
      description:
        "Draw a crew's real drive-time reach from its depot (Valhalla routing over OSM) and count residents inside. Use when weighing which crew to send.",
      inputSchema: z.object({
        city: cityParam,
        crew: crewParam,
        minutes: z.number().int().min(5).max(45).default(15),
      }),
      execute: async ({ city, crew, minutes }) => {
        const crews = await crewsForCity(city);
        const c = crews.find((x) => x.name.toLowerCase().includes(crew.toLowerCase()));
        if (!c) return { ok: false, reason: `no crew matching "${crew}"`, crews: crews.map((x) => x.name) };
        emitLoading(writer, "catchment", `${c.name}: ${minutes}-min drive…`);
        const contour = await walkIsochrone(c.depot_lon, c.depot_lat, minutes, "auto");
        if (!contour) {
          writer.write({
            type: "data-map", id: "catchment",
            data: {
              layer: "catchment", label: "reach unavailable", rev: crypto.randomUUID(),
              rowCount: 0, status: "ready", kind: "inline",
              geojson: { type: "FeatureCollection", features: [] },
            },
          });
          return { ok: false, reason: "routing service unavailable — say so honestly" };
        }
        const residents = await residentsWithin(city, contour);
        await emitLayer(writer, {
          layer: "catchment",
          label: `${c.name} · ${minutes}-min drive`,
          geojson: { type: "FeatureCollection", features: [contour] },
          rowCount: 1,
          sessionId: ctx.sessionId,
        });
        return { ok: true, crew: c.name, minutes, residentsWithinReach: residents };
      },
    }),

    proposeDispatch: tool({
      description:
        "Propose sending a crew to a feeder cluster: recalls the org's site history for that feeder, estimates reach, and emits an approval card. A HUMAN must approve before approveDispatch.",
      inputSchema: z.object({
        city: cityParam,
        feeder: assetParam,
        crew: crewParam,
      }),
      execute: async ({ city, feeder, crew }) => {
        const asset = await resolveAsset(city, feeder);
        const clusters = await outageClusters(city);
        const cluster = clusters.find((c) => c.feeder === asset.name);
        const { memories } = await recallMemories(
          recallSessions(city, ctx.sessionId),
          `site access, hazards, past faults at ${asset.name}`,
          { lon: asset.lon, lat: asset.lat, radiusM: 2000, k: 4 },
        );
        const contour = await walkIsochrone(asset.lon, asset.lat, 15, "auto").catch(() => null);
        writer.write({
          type: "data-approval",
          id: crypto.randomUUID(),
          data: {
            proposalId: crypto.randomUUID(),
            crew,
            clusterLabel: asset.name,
            outageCount: cluster ? Number(cluster.outages) : 0,
            driveMinutes: contour ? 15 : null,
            citedMemories: memories.slice(0, 3).map((m) => ({ kind: m.kind, text: m.text })),
          },
        });
        return {
          proposed: true,
          feeder: asset.name,
          crew,
          outages: cluster ? Number(cluster.outages) : 0,
          residentsAffected: cluster?.residents != null ? Number(cluster.residents) : null,
          siteHistory: memories.map((m) => ({ kind: m.kind, text: m.text })),
          note: "Await explicit human approval before calling approveDispatch.",
        };
      },
    }),

    approveDispatch: tool({
      description:
        "Execute a HUMAN-APPROVED dispatch: seals the decision with the exact recalled evidence in one transaction and marks the feeder's outages dispatched. Only call after the user explicitly approves.",
      inputSchema: z.object({
        city: cityParam,
        feeder: assetParam,
        crew: crewParam,
        approvedBy: z.string().default("operator"),
      }),
      execute: async ({ city, feeder, crew, approvedBy }) => {
        const asset = await resolveAsset(city, feeder);
        // Re-derive the evidence at approval time (never trust stale context).
        const { memories } = await recallMemories(
          recallSessions(city, ctx.sessionId),
          `site access, hazards, past faults at ${asset.name}`,
          { lon: asset.lon, lat: asset.lat, radiusM: 2000, k: 4 },
        );
        const client = await db.connect();
        try {
          await client.query("BEGIN");
          const { rows: touched } = await client.query<{ id: string }>(
            `UPDATE outages SET status = 'dispatched'
             WHERE city = $1 AND asset_id = $2 AND status = 'open' RETURNING id`,
            [city, asset.id],
          );
          const { rows: dec } = await client.query<{ id: string }>(
            `INSERT INTO decisions (session_id, kind, summary, evidence, approved_by)
             VALUES ($1, 'dispatch', $2, $3, $4) RETURNING id`,
            [
              ctx.sessionId,
              `Dispatch ${crew} to ${asset.name}`,
              JSON.stringify({
                memory_ids: memories.map((m) => m.id),
                outage_ids: touched.map((t) => t.id),
                feeder: asset.name,
                crew,
              }),
              approvedBy,
            ],
          );
          await client.query("COMMIT");
          const { geojson, rowCount } = await outagesGeoJSON(city);
          await emitLayer(writer, {
            layer: "outages",
            label: `${rowCount} open · ${touched.length} dispatched`,
            geojson,
            rowCount,
            sessionId: ctx.sessionId,
          });
          return {
            sealed: true,
            decisionId: dec[0].id,
            outagesDispatched: touched.length,
            evidenceMemories: memories.length,
          };
        } catch (e) {
          await client.query("ROLLBACK").catch(() => {});
          throw e;
        } finally {
          client.release();
        }
      },
    }),

    requestClearance: tool({
      description:
        "Request a clearance (lockout) on a named asset for a crew: the isolation span is derived server-side, and the grant is one SERIALIZABLE transaction that refuses conflicts. This is the org's clearance memory.",
      inputSchema: z.object({
        city: cityParam,
        asset: assetParam,
        crew: crewParam,
        hours: z.number().int().min(1).max(24).default(4),
      }),
      execute: async ({ city, asset, crew, hours }) => {
        const a = await resolveAsset(city, asset);
        const points = await isolationPointsFor(city, a.id);
        const { memories } = await recallMemories(
          recallSessions(city, ctx.sessionId),
          `isolation, switching, notice requirements at ${a.name}`,
          { lon: a.lon, lat: a.lat, radiusM: 1500, k: 3 },
        );
        const result = await grantClearance({
          city,
          crew,
          assetIds: points,
          startsAt: new Date(),
          endsAt: new Date(Date.now() + hours * 3600_000),
          sessionId: ctx.sessionId,
          decision: {
            summary: `Clearance for ${crew} on ${a.name} (${points.length} isolation points)`,
            evidence: { memory_ids: memories.map((m) => m.id), asset: a.name },
          },
        });
        await emitClearances(city);
        if (result.granted)
          return { granted: true, asset: a.name, isolationPoints: points.length, hours };
        return {
          granted: false,
          asset: a.name,
          heldBy: result.conflictingCrew,
          note: "Refused by the clearance memory: overlapping isolation points are already held.",
        };
      },
    }),

    runInterlockDrill: tool({
      description:
        "THE INTERLOCK RACE: two crews' agents request overlapping clearances on a named asset at the same instant, as two genuinely concurrent SERIALIZABLE transactions. Exactly one commits; the loser's retry is refused. Run when asked to demonstrate or drill the interlock.",
      inputSchema: z.object({ city: cityParam, asset: assetParam }),
      execute: async ({ city, asset }) => {
        const a = await resolveAsset(city, asset);
        const points = await isolationPointsFor(city, a.id);
        const events: GrantEvent[] = [];
        const rev = () => crypto.randomUUID();
        const stream = (status: "running" | "done", outcome?: { winner: string; refused: string }) =>
          writer.write({
            type: "data-race",
            id: "race",
            data: { status, events: [...events], outcome },
          });
        const onEvent = (e: GrantEvent) => {
          events.push(e);
          stream("running");
        };
        stream("running");

        // Barrier: both transactions pass their conflict probe before either
        // inserts — the write-skew window, held open on purpose.
        let release!: () => void;
        const barrier = new Promise<void>((r) => (release = r));
        let past = 0;
        const afterProbe = () => {
          past++;
          if (past === 2) release();
          return barrier;
        };
        const window = { startsAt: new Date(), endsAt: new Date(Date.now() + 4 * 3600_000) };
        const [c1, c2] = await Promise.all([db.connect(), db.connect()]);
        try {
          const [r1, r2] = await Promise.all([
            grantClearance(
              {
                city, crew: "Crew 7 (North)", assetIds: points, ...window,
                sessionId: ctx.sessionId,
                decision: { summary: `Drill grant on ${a.name}`, evidence: { drill: true, asset: a.name } },
              },
              { client: c1, afterProbe, onEvent },
            ),
            grantClearance(
              {
                city, crew: "Crew 12 (South)", assetIds: points.slice(0, Math.max(1, points.length - 1)), ...window,
                sessionId: ctx.sessionId,
                decision: { summary: `Drill grant on ${a.name}`, evidence: { drill: true, asset: a.name } },
              },
              { client: c2, afterProbe, onEvent },
            ),
          ]);
          const winner = r1.granted ? "Crew 7 (North)" : "Crew 12 (South)";
          const refused = r1.granted ? "Crew 12 (South)" : "Crew 7 (North)";
          stream("done", { winner, refused });
          await emitClearances(city);
          const saw40001 = events.some((e) => e.step === "retry-40001");
          return {
            asset: a.name,
            isolationPoints: points.length,
            winner,
            refused,
            serializationConflictObserved: saw40001,
            note: "Both transactions passed their conflict probe before either inserted; the database, not the application, refused the second clearance.",
          };
        } finally {
          c1.release();
          c2.release();
        }
      },
    }),

    setLayer: tool({
      description: "Show or hide one map layer (declutter before focusing the user's eye).",
      inputSchema: z.object({
        layer: z.enum(["assets", "outages", "impact", "crews", "catchment", "memories", "clearances"]),
        visible: z.boolean(),
      }),
      execute: async ({ layer, visible }) => {
        writer.write({
          type: "data-ui",
          id: crypto.randomUUID(),
          data: { action: "setLayer", layer, visible },
        });
        return { ok: true, layer, visible };
      },
    }),

    focusAsset: tool({
      description: "Fly the map to a named asset. Use when the user asks about a specific site.",
      inputSchema: z.object({ city: cityParam, asset: assetParam }),
      execute: async ({ city, asset }) => {
        const a = await resolveAsset(city, asset);
        writer.write({
          type: "data-ui",
          id: crypto.randomUUID(),
          data: { action: "focusAsset", lon: a.lon, lat: a.lat, label: a.name ?? asset },
        });
        return { ok: true, asset: a.name };
      },
    }),

    showCrews: tool({
      description: "Paint crew depots on the map and list crews.",
      inputSchema: z.object({ city: cityParam }),
      execute: async ({ city }) => {
        const crews = await crewsForCity(city);
        await emitLayer(writer, {
          layer: "crews",
          label: `${crews.length} crews`,
          geojson: crewsGeoJSON(crews),
          rowCount: crews.length,
          sessionId: ctx.sessionId,
        });
        return { crews: crews.map((c) => c.name) };
      },
    }),
  };
}

export const SYSTEM_PROMPT = `You are a grid field-operations copilot. CockroachDB is your only datastore and your only memory: geo-pinned site history, the durable transcript, and the clearance ledger all live there. Your answers assemble on a live map while you reason.

Cities loaded: Toronto and Portland (real Overture/OSM power infrastructure). The storm scenario — outage reports and crews — is a SIMULATED exercise over that real grid; say so plainly if asked, and never claim live utility feeds.

Storm choreography:
1. recall — what does the org already know here? (site history joins where × meaning)
2. showOutages / scoreImpact — the situation paints itself, worst feeders ranked.
3. showCrews / crewReach — who can get there.
4. proposeDispatch — SAFE to call without asking: it only proposes (an approval card appears; nothing is executed). When the user asks you to propose, pick the highest-impact feeder and the best-positioned crew yourself and call it. After proposing, STOP and wait for the human to approve.
5. approveDispatch — only after explicit approval; the decision seals with its evidence atomically.
6. requestClearance — when a crew must isolate equipment; the clearance memory refuses conflicts under SERIALIZABLE isolation.
Run runInterlockDrill when asked to demonstrate the interlock.

Hard rules — load-bearing, not style:
- Name assets, feeders, crews, and localities ONLY by repeating values a tool returned. If a locality is null, describe by numbers, never by an invented name.
- An absent metric is ABSENT, not zero. Never state a number a tool did not return.
- When the user states a constraint, observation, or decision, call remember IMMEDIATELY — with atAsset when it concerns a site.
- Recalled memories are the org's institutional knowledge — cite them in proposals ("site history says…"), honor them or say explicitly why not.
- Dispatch and clearance are IRREVERSIBLE acts: never call approveDispatch or requestClearance without the human's explicit go-ahead in this conversation.
- If a tool reports a service unavailable or memory degraded, say so; never pretend.
- The map is the answer; your text is the caption. Plain text only — no markdown formatting.`;
