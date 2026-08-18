// Take One — a directed take, not a rehearsal.
//
// Differences from capture-rehearsal.mjs: deliberate holds on the money shots
// so the edit has room, a retry on the approval beat (the one beat the model
// sometimes answers in prose), and the promotion/memory beat.
//
// The capture is the VIEWPORT ONLY — no tab strip, no address bar — so the
// localhost origin never appears in frame. The only URL in the film is on the
// CTA card, which is Remotion and prop-driven.
//
// ⚠ Re-seed before every take: an approved reroute MUTATES the shipments the
// take depends on, so a second take against the same data opens with zero
// exposure. Measured 2026-08-17.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, renameSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3001";
const OUTDIR = process.env.OUTDIR ?? "../film/captures";
const OUT = `${OUTDIR}/take-one.mp4`;
const W = 1920, H = 1080;
mkdirSync(OUTDIR, { recursive: true });

const t0 = Date.now();
const beats = [];
const mark = (name) => {
  const at = (Date.now() - t0) / 1000;
  beats.push({ name, at: Number(at.toFixed(2)) });
  console.log(`  [${at.toFixed(1).padStart(6)}s] ${name}`);
};

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: W, height: H },
  recordVideo: { dir: OUTDIR, size: { width: W, height: H } },
  deviceScaleFactor: 1,
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

const composerBusy = () => page.waitForSelector(".chat-composer:not([data-status='ready'])", { timeout: 15000 });
const composerIdle = () => page.waitForSelector(".chat-composer[data-status='ready']", { timeout: 220000 });

await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__paints?.exposure !== undefined, null, { timeout: 45000 });
await page.waitForTimeout(3500);
mark("B1 hero — stack strip, live 511 badge");

await page.getByRole("button", { name: "Ask LaneMemory" }).click();
await page.waitForTimeout(900);
const input = page.locator("#lane-copilot-input");
const send = page.getByRole("button", { name: "Send message" });

async function ask(text, label, { type = false, hold = 3000 } = {}) {
  if (type) { await input.click(); await input.type(text, { delay: 34 }); }
  else await input.fill(text);
  await page.waitForTimeout(500);
  await send.click();
  mark(`${label} — asked`);
  await composerBusy();
  await composerIdle();
  mark(`${label} — answered`);
  await page.waitForTimeout(hold);
}

// B2 — the cold open: recall + live events + fleet + exposure assemble.
await ask("A closure just landed on the 401 — what does the org already know about these lanes, and which loads are exposed?",
          "B2 recall + exposure", { type: true, hold: 4500 });

// B3 — proposal. Verbatim the phrasing that has worked in every green e2e run.
await ask("Propose a reroute for the worst-exposed shipment.", "B3 proposal", { hold: 1200 });

const approve = page.getByRole("button", { name: "Approve reroute" }).first();
let card = await approve.isVisible().catch(() => false);
if (!card) {
  mark("B3 no card — retrying once with an explicit instruction");
  await ask("Use the proposeReroute tool now and show me the approval card for that shipment.",
            "B3 proposal (retry)", { hold: 1200 });
  card = await approve.isVisible().catch(() => false);
}

if (card) {
  await page.waitForTimeout(3200);          // hold on the cited evidence
  mark("B4 approval card held (cited memories + live events)");
  await approve.click();
  await composerBusy(); await composerIdle();
  await page.waitForTimeout(4000);
  mark("B4 approved — decision sealed, route repainted");
} else {
  mark("B4 SKIPPED — approval card did not render after retry");
}

// B5 — the interlock. Hold long: the refusal banner is the technical kill-shot.
await ask("Run the slot race at DC Mississauga Dock 1 to show the booking interlock.",
          "B5 slot race", { hold: 5500 });

// B6 — teach it something; it lands as PERSONAL.
// Name a facility that EXISTS, or the agent refuses to pin it (correctly) and
// the memory lands Network-wide instead of as a ring on the map. Observed in
// Take One with a fabricated "Ajax DC".
await ask("Remember this: DC Markham will not take drop trailers after 18:00.",
          "B6 taught (personal)", { hold: 2500 });

// B7 — the memory surface: personal vs institutional, and who taught it.
try {
  await page.getByRole("link", { name: "Memory" }).first().click({ timeout: 5000 });
} catch {
  await page.goto(`${BASE}/memory`, { waitUntil: "domcontentloaded" });
}
await page.waitForTimeout(5000);
mark("B7 memory surface — scope badges");

const paints = await page.evaluate(() => ({ ...(window.__paints ?? {}) }));
mark("END");
const video = page.video();
await context.close();
await browser.close();
if (video) renameSync(await video.path(), OUT);

writeFileSync(`${OUTDIR}/take-one-beats.json`, JSON.stringify({ beats, paints, errors }, null, 2));
console.log("\npaints:", JSON.stringify(paints));
console.log("errors:", errors.length ? errors.slice(0, 3) : "none");
console.log("runtime:", beats.at(-1).at, "s →", OUT);
