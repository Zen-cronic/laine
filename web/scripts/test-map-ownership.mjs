// Proves the map-ownership fix end-to-end through the REAL agent path:
// a layer the agent paints must survive the dashboard's 15s refresh.
// Asserts on the map's own paint counter (window.__paints), never on pixels.
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:3001";
const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1600, height: 900 } });
page.on("console", (m) => { if (m.type() === "error") console.log("  [browser error]", m.text().slice(0, 160)); });

await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => {
  const p = window.__paints; return p && p.facilities !== undefined;
}, null, { timeout: 30000 });

const dashboard = await page.evaluate(() => ({ ...window.__paints }));
console.log("1. dashboard paints:", JSON.stringify(dashboard));

await page.getByRole("button", { name: /Ask LaneMemory/i }).click();
const box = page.getByPlaceholder(/Ask about an exposed load/i);
await box.waitFor({ state: "visible", timeout: 10000 });
// showFacilities({categories:['demo_dc']}) paints 3 features where the
// dashboard paints every logistics facility — an unambiguous discriminator.
await box.fill("Show only the demo distribution centres on the map — category demo_dc, nothing else.");
await page.getByRole("button", { name: "Send message" }).click();
console.log("2. asked the agent to paint ONLY the demo DCs (facilities layer)");

// Wait for the agent to repaint memories to its own top-k (≠ the dashboard's count).
await page.waitForFunction(
  (dash) => window.__paints.facilities !== dash,
  dashboard.facilities,
  { timeout: 120000 },
);
const agentCount = await page.evaluate(() => window.__paints.facilities);
console.log(`3. agent painted facilities = ${agentCount} (dashboard had ${dashboard.facilities})`);

console.log("4. holding 20s — long enough for the 15s dashboard refresh to fire...");
await page.waitForTimeout(20000);
const after = await page.evaluate(() => window.__paints.facilities);
console.log(`5. after the dashboard refresh, facilities = ${after}`);

const ok = after === agentCount && after !== dashboard.facilities;
console.log(ok
  ? `PASS — the agent's answer survived the dashboard poll (${after} held)`
  : `FAIL — expected ${agentCount} to survive, got ${after} (dashboard=${dashboard.facilities})`);
await b.close();
process.exit(ok ? 0 : 1);
