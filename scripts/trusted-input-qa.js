import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createDevServer } from './dev-server.js';
import { OpeningSession } from '../opening-session.js';

const source = process.argv.includes('--source');
const baseline = process.argv.includes('--baseline');
if (baseline && !source) throw Error('Baseline requires source mode');
const server = await createDevServer({ port: 0, source, isolated: false });
const origin = `http://127.0.0.1:${server.address().port}/${source ? '__source__/' : 'plain/'}`;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const record = new OpeningSession({ rule: 'freestyle', workflow: 'duel', initialBlackSeat: null }).record();
const contexts = [];
async function open({ touch = false } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...(touch ? { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } } : {}) });
  contexts.push(context);
  await context.addInitScript(({ record, source }) => {
    const scope = source ? '/__source__/' : '/plain/';
    localStorage.setItem(`gomoku-opening:${scope}:v1`, JSON.stringify({ unified: true, record, perspective: 1 }));
    localStorage.setItem('gomoku-pondering', 'false');
    localStorage.setItem('gomoku-thinking-ms', '100');
    localStorage.removeItem('gomoku-assisted-input');
  }, { record, source });
  const page = await context.newPage();
  await page.goto(origin + '?view=simple');
  await page.waitForFunction(() => document.querySelector('#boardSvg')?.dataset.stage === 'setup', null, { timeout: 60000 });
  return page;
}
const start = page => page.locator('#simpleOpeningFlow [data-flow-action="start"][data-value="0"]');
const ready = page => page.waitForFunction(() => document.querySelector('#boardSvg')?.dataset.stage === 'play' && document.querySelector('#boardSvg')?.getAttribute('aria-disabled') === 'false', null, { timeout: 60000 });
async function scriptMove(page) {
  return page.evaluate(() => {
    const target = [...document.querySelectorAll('#boardSvg .hit-target')].find(node => Number(node.getAttribute('cx')) === 310 && Number(node.getAttribute('cy')) === 310);
    if (!target) throw Error('Center hit target missing');
    let clicks = 0, trusted = null;
    target.addEventListener('click', event => { clicks++; trusted = event.isTrusted; }, { once: true });
    const rect = target.getBoundingClientRect(), clientX = rect.x + rect.width / 2, clientY = rect.y + rect.height / 2;
    for (const type of ['pointerdown', 'pointerup']) target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX, clientY }));
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX, clientY }));
    return { clicks, trusted, black: document.querySelectorAll('#boardSvg [data-stone][data-color="1"]').length };
  });
}
try {
  const page = await open();
  const startAttempt = await page.evaluate(() => {
    const button = document.querySelector('#simpleOpeningFlow [data-flow-action="start"][data-value="0"]');
    if (!button) throw Error('Start control missing');
    let trusted = null; button.addEventListener('click', e => { trusted = e.isTrusted; }, { once: true });
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return { trusted, stage: document.querySelector('#boardSvg').dataset.stage };
  });
  assert.equal(startAttempt.trusted, false);
  assert.equal(startAttempt.stage, baseline ? 'play' : 'setup');
  if (!baseline) await start(page).click();
  await ready(page);
  const synthetic = await scriptMove(page);
  assert.deepEqual(synthetic, { clicks: 1, trusted: false, black: baseline ? 1 : 0 });
  if (!baseline) {
    const blockedKeys = await page.evaluate(() => {
      const board = document.querySelector('#boardSvg'); board.focus();
      board.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return document.querySelectorAll('#boardSvg [data-stone][data-color="1"]').length;
    });
    assert.equal(blockedKeys, 0);
    await page.locator('#boardSvg .hit-target[aria-label^="选择 H8 "]').click();
    await page.waitForSelector('#boardSvg [data-stone="112"][data-color="1"]');
    const keyboard = await open(); await start(keyboard).click(); await ready(keyboard);
    await keyboard.locator('#boardSvg').focus(); await keyboard.keyboard.press('Enter');
    await keyboard.waitForSelector('#boardSvg [data-stone="112"][data-color="1"]');
    const touch = await open({ touch: true }); await start(touch).tap(); await ready(touch);
    const point = touch.locator('#boardSvg .hit-target[aria-label^="选择 H8 "]');
    await point.tap(); await point.tap();
    await touch.waitForSelector('#boardSvg [data-stone="112"][data-color="1"]');
    const compatibility = await open(); await start(compatibility).click(); await ready(compatibility);
    await compatibility.locator('[data-quick-trigger]').click();
    await compatibility.locator('#simpleQuickTools [data-input-compat]').click();
    assert.equal(await compatibility.locator('#simpleQuickTools [data-input-compat]').getAttribute('aria-checked'), 'true');
    assert.deepEqual(await scriptMove(compatibility), { clicks: 1, trusted: false, black: 1 });
  }
  console.log(`PASS ${baseline ? 'baseline accepts synthetic input' : source ? 'source protects input' : 'published input protection'}: ${JSON.stringify({ startAttempt, synthetic })}`);
} finally { await Promise.all(contexts.map(context => context.close())); await browser.close(); await new Promise(resolve => server.close(resolve)); }
