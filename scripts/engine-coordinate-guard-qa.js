import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createDevServer } from './dev-server.js';

// Compare the prior receiver and current receiver with the same real Worker.
const baseline = process.argv.includes('--baseline');
const dropCoordinates = process.argv.includes('--drop-coordinates');
const server = await createDevServer({ port: 0, source: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const context = await browser.newContext({ serviceWorkers: 'block' });
await context.addInitScript(drop => {
  localStorage.setItem('gomoku-pondering', 'false');
  localStorage.setItem('gomoku-thinking-ms', '100');
  const original = Worker.prototype.addEventListener;
  window.__coordinateProbe = { replacements: 0 };
  Worker.prototype.addEventListener = function(type, listener, options) {
    if (type !== 'message' || typeof listener !== 'function') return original.call(this, type, listener, options);
    return original.call(this, type, function(event) {
      const data = event.data;
      if (data?.type !== 'move' || !data.result) return listener.call(this, event);
      const changed = data.result.index === 0 ? 1 : 0;
      window.__coordinateProbe = { replacements: window.__coordinateProbe.replacements + 1,
        original: data.result.index, replacement: changed, x: data.result.x, y: data.result.y, dropped: drop };
      const result = { ...data.result, index: changed };
      if (drop) { delete result.x; delete result.y; }
      return listener.call(this, { data: { ...data, result } });
    }, options);
  };
}, dropCoordinates);
try {
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/__source__/');
  await page.waitForFunction(() => document.querySelector('#boardSvg')?.getAttribute('aria-disabled') === 'false', null, { timeout: 60000 });
  await page.locator('.hit-target[aria-label^="选择 H8 "]').click();
  await page.waitForFunction(() => window.__coordinateProbe.replacements > 0 &&
    (document.querySelector('#boardSvg [data-stone][data-color="2"]') || !document.querySelector('#retryButton').hidden), null, { timeout: 45000 });
  const result = await page.evaluate(() => ({ probe: window.__coordinateProbe,
    placed: [...document.querySelectorAll('#boardSvg [data-stone][data-color="2"]')].map(node => Number(node.dataset.stone)),
    retry: !document.querySelector('#retryButton').hidden }));
  assert.ok(result.probe.replacements > 0, JSON.stringify(result));
  assert.equal(result.probe.dropped, dropCoordinates);
  assert.notEqual(result.probe.original, result.probe.replacement);
  assert.equal(result.probe.original, result.probe.y * 15 + result.probe.x);
  if (baseline) { assert.deepEqual(result.placed, [result.probe.replacement]); assert.equal(result.retry, false); }
  else { assert.deepEqual(result.placed, []); assert.equal(result.retry, true); }
  console.log('PASS ' + (baseline ? 'previous receiver accepts substituted index' : 'substituted index rejected') +
    (dropCoordinates ? ' with coordinates removed' : ' with mismatched coordinates') + ': ' + JSON.stringify(result));
} finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }
