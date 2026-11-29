import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createDevServer } from "./dev-server.js";

// This exercises the real WASM workers independently of the retired UI flow.
const server = await createDevServer({ port: 0 });
const browser = await chromium.launch({ headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  ...(process.env.CHROME_ARGS ? { args: JSON.parse(process.env.CHROME_ARGS) } : {}) });
const context = await browser.newContext({ serviceWorkers: "block" });
try {
  const page = await context.newPage();
  for (const variant of ["rapfi-single-simd128", "rapfi-single", "rapfi-multi-simd128", "rapfi-multi"]) {
    await page.goto(`http://127.0.0.1:${server.address().port}/ai/tests/engine-harness.html`);
    const first = await page.evaluate(async variant => {
      const { GomokuEngine } = await import("../engine.js");
      globalThis.qaStats = [];
      globalThis.qaEngine = new GomokuEngine({ variant, threads: 2, onStats: event => qaStats.push(event) });
      await qaEngine.init();
      globalThis.qaBoard = new Uint8Array(225);
      const opening = await qaEngine.search({ board: qaBoard, sideToMove: 1, timeMs: 200, requestId: 1 });
      qaBoard[opening.index] = 1;
      await qaEngine.ponder({ board: qaBoard, sideToMove: 2, requestId: 2 });
      return opening;
    }, variant);
    assert.equal(first.evaluator, "mix9svq");
    await page.waitForFunction(() => qaStats.some(event => event.phase === "ponder" && event.stats.assessment), undefined, { timeout: 10000 });
    const interrupted = await page.evaluate(async () => {
      const white = qaBoard.findIndex(value => !value); qaBoard[white] = 2;
      const original = [...qaBoard];
      const move = await qaEngine.search({ board: qaBoard, sideToMove: 1, timeMs: 400, requestId: 3 });
      const unchanged = JSON.stringify([...qaBoard]) === JSON.stringify(original);
      qaBoard[move.index] = 1;
      await qaEngine.ponder({ board: qaBoard, sideToMove: 2, requestId: 4 });
      return { move, unchanged };
    });
    assert.ok(interrupted.unchanged);
    assert.equal(interrupted.move.evaluator, "mix9svq");
    assert.ok(interrupted.move.assessment?.winRate >= 0 && interrupted.move.assessment.winRate <= 1);
    await page.waitForFunction(() => qaStats.some(event => event.requestId === 4), undefined, { timeout: 10000 });
    const reset = await page.evaluate(async () => {
      qaEngine.reset(); const boundary = qaStats.length;
      const fresh = await qaEngine.search({ board: new Uint8Array(225), sideToMove: 1, timeMs: 200, requestId: 5 });
      await new Promise(resolve => setTimeout(resolve, 350));
      const late = qaStats.slice(boundary).some(event => [2, 4].includes(event.requestId));
      qaEngine.dispose(); return { fresh, late };
    });
    assert.equal(reset.late, false);
    assert.equal(reset.fresh.evaluator, "mix9svq");
    console.log(`PASS real ${variant}: opening, background, interruption and reset`);
  }
} finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }
