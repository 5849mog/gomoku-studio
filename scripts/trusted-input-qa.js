import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createDevServer } from './dev-server.js';
import { OpeningSession } from '../opening-session.js';

const source = process.argv.includes('--source');
const baseline = process.argv.includes('--baseline');
const legacyBaseline = process.argv.includes('--legacy-baseline');
if ((baseline || legacyBaseline) && !source) throw Error('Baseline requires source mode');
const acceptsSynthetic = baseline || legacyBaseline;
const server = await createDevServer({ port: 0, source, isolated: false });
const origin = `http://127.0.0.1:${server.address().port}/${source ? '__source__/' : 'plain/'}`;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const record = new OpeningSession({ rule: 'freestyle', workflow: 'duel', initialBlackSeat: null }).record();
const contexts = [];
async function open({ touch = false, legacyPreference = false } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...(touch ? { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } } : {}) });
  contexts.push(context);
  await context.addInitScript(({ record, source, legacyPreference }) => {
    const scope = source ? '/__source__/' : '/plain/';
    localStorage.setItem(`gomoku-opening:${scope}:v1`, JSON.stringify({ unified: true, record, perspective: 1 }));
    localStorage.setItem('gomoku-pondering', 'false');
    localStorage.setItem('gomoku-thinking-ms', '100');
    if (legacyPreference) localStorage.setItem('gomoku-assisted-input', 'true');
    else localStorage.removeItem('gomoku-assisted-input');
  }, { record, source, legacyPreference });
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
  const page = await open({ legacyPreference: legacyBaseline });
  if (legacyBaseline) assert.equal(await page.evaluate(() => localStorage.getItem('gomoku-assisted-input')), 'true');
  const startAttempt = await page.evaluate(() => {
    const button = document.querySelector('#simpleOpeningFlow [data-flow-action="start"][data-value="0"]');
    if (!button) throw Error('Start control missing');
    let trusted = null; button.addEventListener('click', e => { trusted = e.isTrusted; }, { once: true });
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return { trusted, stage: document.querySelector('#boardSvg').dataset.stage };
  });
  assert.equal(startAttempt.trusted, false);
  assert.equal(startAttempt.stage, acceptsSynthetic ? 'play' : 'setup');
  if (!acceptsSynthetic) await start(page).click();
  await ready(page);
  const synthetic = await scriptMove(page);
  assert.deepEqual(synthetic, { clicks: 1, trusted: false, black: acceptsSynthetic ? 1 : 0 });
  if (!acceptsSynthetic) {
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
    const legacy = await open({ legacyPreference: true });
    assert.equal(await legacy.locator('[data-input-compat], #lanInputCompatibility').count(), 0);
    const legacyStage = await legacy.evaluate(() => {
      document.querySelector('#simpleOpeningFlow [data-flow-action="start"][data-value="0"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return document.querySelector('#boardSvg').dataset.stage;
    });
    assert.equal(legacyStage, 'setup');
    await start(legacy).click(); await ready(legacy);
    assert.deepEqual(await scriptMove(legacy), { clicks: 1, trusted: false, black: 0 });
    assert.equal(await legacy.evaluate(() => localStorage.getItem('gomoku-assisted-input')), 'true');
  }
  console.log(`PASS ${baseline ? 'baseline accepts synthetic input' : legacyBaseline ? 'legacy opt-in accepts synthetic input' : source ? 'source protects input including legacy preference' : 'published input protection including legacy preference'}: ${JSON.stringify({ startAttempt, synthetic })}`);
} finally { await Promise.all(contexts.map(context => context.close())); await browser.close(); await new Promise(resolve => server.close(resolve)); }
