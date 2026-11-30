import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createDevServer } from './dev-server.js';

// --baseline expects the old onmessage receiver to accept the substituted move.
const baseline = process.argv.includes('--baseline');
const server = await createDevServer({ port: 0, source: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), args: JSON.parse(process.env.CHROME_ARGS || '[]') });
const context = await browser.newContext({ serviceWorkers: 'block' });
await context.addInitScript(() => {
  localStorage.setItem('gomoku-pondering', 'false');
  localStorage.setItem('gomoku-thinking-ms', '100');
  const NativeWorker = window.Worker;
  window.__moves = [];
  window.Worker = class extends NativeWorker {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', e => { if (e.data?.type === 'move') window.__moves.push({ requestId: e.data.requestId, index: e.data.result.index }); });
    }
  };
});
try {
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/__source__/`);
  await page.waitForFunction(() => {
    const board = document.querySelector('#boardSvg');
    return board?.dataset.stage === 'play' && board.getAttribute('aria-disabled') === 'false';
  }, undefined, { timeout: 60000 });
  await page.evaluate(() => {
    const original = Worker.prototype.postMessage;
    window.__patch = { requests: 0, callbacks: 0, replacements: 0, hadHandler: false };
    Worker.prototype.postMessage = function(data, ...args) {
      if (data?.type === 'search') {
        __patch.requests++;
        const board = Array.from(data.board);
        const handler = this.onmessage;
        __patch.hadHandler = typeof handler === 'function';
        // In the new implementation the slot is empty. A no-op receiver lets
        // the identical substitution be observed without inventing a callback.
        this.onmessage = event => {
          if (event.data?.type !== 'move') return handler?.call(this, event);
          __patch.callbacks++;
          const index = board.findIndex((cell, i) => cell === 0 && i !== event.data.result.index);
          if (index < 0) return handler?.call(this, event);
          __patch.replacements++;
          return handler?.call(this, { data: { ...event.data, result: { ...event.data.result, index } } });
        };
      }
      return original.call(this, data, ...args);
    };
  });
  await page.locator('.hit-target:is([aria-label^="选择 H8 "],[aria-label="编辑 H8"])').click();
  await page.waitForFunction(() => document.querySelectorAll('#boardSvg [data-stone][data-color="2"]').length === 1, undefined, { timeout: 30000 });
  const result = await page.evaluate(() => ({ patch: __patch, moves: __moves, placed: Number(document.querySelector('#boardSvg [data-stone][data-color="2"]').dataset.stone) }));
  assert.ok(result.patch.requests > 0 && result.patch.callbacks > 0 && result.patch.replacements > 0, JSON.stringify(result));
  assert.ok(result.moves.length > 0, JSON.stringify(result));
  const original = result.moves.at(-1).index;
  if (baseline) { assert.equal(result.patch.hadHandler, true); assert.notEqual(result.placed, original); }
  else { assert.equal(result.patch.hadHandler, false); assert.equal(result.placed, original); }
  console.log(`PASS ${baseline ? 'baseline reproduced' : 'replacement attempted; real engine move preserved'}: ${JSON.stringify(result)}`);
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
