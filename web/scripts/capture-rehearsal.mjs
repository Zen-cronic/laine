// Rehearsal capture: drives the run-of-show beats against the real app and
// records the click-path, so beat TIMINGS are measured rather than guessed.
//
// ⚠ This is a REHEARSAL recorder, not the finishing one. recordVideo is
// 25fps/VP8/~1Mbit — too soft for the monospaced UI text in the final cut.
// Final capture = Recordly/Screen Studio over the deployed URL.
//
// Measured on this machine 2026-08-17: the x11grab-over-Xvfb path records a
// BLACK frame — Chromium does not map a window on the virtual display even
// with --ozone-platform=x11 (no window manager present). Verified by grabbing
// a frame mid-run and looking at it. Do not re-attempt without a WM.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, renameSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3001";
const OUTDIR = process.env.OUTDIR ?? "../film/captures";
const OUT = `${OUTDIR}/rehearsal.mp4`;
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
  // recordVideo.size MUST match the viewport or the capture lands letterboxed
  // in the top-left corner (documented default: scales to fit 800x800).
  recordVideo: { dir: OUTDIR, size: { width: W, height: H } },
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__paints?.exposure !== undefined, null, { timeout: 40000 });
await page.waitForTimeout(2500);
mark("B1 hero on screen (stack strip + map)");

await page.getByRole("button", { name: "Ask LaneMemory" }).click();
const input = page.locator("#lane-copilot-input");
const send = page.getByRole("button", { name: "Send message" });

async function turn(text, label, typeIt = false) {
  if (typeIt) { await input.click(); await input.type(text, { delay: 38 }); }
  else await input.fill(text);
  mark(`${label} — asked`);
  await send.click();
  await page.waitForSelector(".chat-composer:not([data-status='ready'])", { timeout: 15000 });
  await page.waitForSelector(".chat-composer[data-status='ready']", { timeout: 200000 });
  await page.waitForTimeout(1800);
  mark(`${label} — answered`);
}

await turn("A closure just landed on the 401 — what does the org know about these lanes, and which loads are exposed?",
           "B2 recall + exposure", true);
await turn("Propose a reroute for the worst-exposed shipment.", "B3 proposal");
// The proposal beat is the one place the model varies: it sometimes answers
// in prose without emitting the approval card. Wait generously, and say so
// plainly rather than failing the whole capture.
const approve = page.getByRole("button", { name: "Approve reroute" }).first();
let approved = false;
try {
  await approve.waitFor({ state: "visible", timeout: 60000 });
  await approve.click();
  approved = true;
  mark("B4 human approved");
} catch {
  mark("B4 SKIPPED — no approval card this run (model answered in prose)");
}
if (approved) {
  await page.waitForSelector(".chat-composer:not([data-status='ready'])", { timeout: 15000 });
  await page.waitForSelector(".chat-composer[data-status='ready']", { timeout: 200000 });
  await page.waitForTimeout(2000);
  mark("B4 sealed + rerouted");
}

await turn("Run the slot race at DC Mississauga Dock 1 to show the booking interlock.", "B5 slot race");
await turn("Remember this: the Ajax DC will not take drop trailers after 18:00.", "B6 taught (personal)");
await page.waitForTimeout(1500);

const paints = await page.evaluate(() => ({ ...window.__paints }));
mark("END");
const video = page.video();
await context.close();
await browser.close();
if (video) renameSync(await video.path(), OUT);

writeFileSync(`${OUTDIR}/rehearsal-beats.json`, JSON.stringify({ beats, paints, errors }, null, 2));
console.log("\npaints:", JSON.stringify(paints));
console.log("errors:", errors.length ? errors.slice(0, 3) : "none");
console.log("runtime:", beats.at(-1).at, "s →", OUT);
