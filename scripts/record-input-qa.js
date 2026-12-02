import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createDevServer } from './dev-server.js';
import { OpeningSession } from '../opening-session.js';

const source = process.argv.includes('--source');
const baseline = process.argv.includes('--baseline');
if (baseline && !source) throw Error('Baseline requires source mode');
const server = await createDevServer({ port: 0, source, isolated: false });
const origin = `http://127.0.0.1:${server.address().port}/${source ? '__source__/' : 'plain/'}`;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const initial = new OpeningSession({ rule: 'freestyle', workflow: 'duel', initialBlackSeat: null }).record();
const incoming = new OpeningSession({ rule: 'freestyle', workflow: 'follow', initialBlackSeat: 0 });
for (const index of [112, 113]) incoming.apply({ type: 'stone', index });
const recordText = JSON.stringify(incoming.record());
// Playwright's in-memory File payload dispatches synthetic change events.
// A real path uses the browser's file-input protocol and trusted events.
const fixtureDirectory = await mkdtemp(join(tmpdir(), 'gomoku-record-qa-'));
const recordPath = join(fixtureDirectory, 'import.json');
await writeFile(recordPath, recordText);
const contexts = [];
async function open({ simple = false, touch = false } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true,
    ...(touch ? { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } } : { viewport: { width: 1280, height: 900 } }) });
  contexts.push(context);
  await context.addInitScript(({ initial, source }) => {
    const scope = source ? '/__source__/' : '/plain/';
    localStorage.setItem(`gomoku-opening:${scope}:v1`, JSON.stringify({ unified: true, record: initial, perspective: 1 }));
    localStorage.setItem('gomoku-pondering', 'false');
    localStorage.setItem('gomoku-thinking-ms', '100');
  }, { initial, source });
  const page = await context.newPage();
  await page.goto(origin + (simple ? '?view=simple' : ''));
  await page.waitForFunction(() => document.querySelector('#boardSvg')?.dataset.stage === 'setup', null, { timeout: 60000 });
  return page;
}
async function syntheticExport(page) {
  return page.evaluate(async () => {
    const blobs = [], links = [], events = [];
    const originalUrl = URL.createObjectURL, originalClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = blob => { blobs.push(blob); return 'blob:record-qa'; };
    HTMLAnchorElement.prototype.click = function() { links.push(this.download); };
    try {
      for (const id of ['exportJson', 'exportSgf']) {
        const button = document.getElementById(id);
        button.addEventListener('click', event => events.push(event.isTrusted), { once: true });
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }
      return { events, handlers: ['exportJson', 'exportSgf'].map(id => typeof document.getElementById(id).onclick),
        links, texts: await Promise.all(blobs.map(blob => blob.text())) };
    } finally { URL.createObjectURL = originalUrl; HTMLAnchorElement.prototype.click = originalClick; }
  });
}
try {
  const page = await open();
  const attempt = await syntheticExport(page);
  assert.deepEqual(attempt.events, [false, false]);
  if (baseline) {
    assert.equal(attempt.links.length, 2);
    assert.equal(JSON.parse(attempt.texts[0]).format, 'gomoku-opening');
    assert.match(attempt.texts[1], /\(;FF\[/);
    assert.deepEqual(attempt.handlers, ['function', 'function']);
  } else {
    assert.equal(attempt.links.length, 0);
    assert.deepEqual(attempt.texts, []);
    assert.deepEqual(attempt.handlers, ['object', 'object']); // onclick is null
  }
  const pickerAttempt = await page.evaluate(() => {
    const input = document.querySelector('#recordFile'), original = HTMLInputElement.prototype.click;
    let calls = 0, trusted = null;
    HTMLInputElement.prototype.click = function() { if (this === input) { calls++; return; } return original.call(this); };
    try {
      const button = document.querySelector('#importRecord');
      button.addEventListener('click', event => { trusted = event.isTrusted; }, { once: true });
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return { calls, trusted, handler: typeof button.onclick };
    } finally { HTMLInputElement.prototype.click = original; }
  });
  assert.deepEqual(pickerAttempt, { calls: baseline ? 1 : 0, trusted: false, handler: baseline ? 'function' : 'object' });
  await page.evaluate(text => {
    const input = document.querySelector('#recordFile'), data = new DataTransfer();
    data.items.add(new File([text], 'probe.json', { type: 'application/json' })); input.files = data.files;
    window.__recordProbe = { files: input.files.length, trusted: null, reads: 0 };
    const original = File.prototype.text;
    File.prototype.text = function(...args) { window.__recordProbe.reads++; return original.apply(this, args); };
    input.addEventListener('change', event => { window.__recordProbe.trusted = event.isTrusted; }, { once: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, recordText);
  if (baseline) await page.waitForFunction(() => document.querySelector('#recordDialog').open, null, { timeout: 5000 });
  else await page.waitForTimeout(350);
  const injected = await page.evaluate(() => ({ ...window.__recordProbe, open: document.querySelector('#recordDialog').open,
    changeHandler: typeof document.querySelector('#recordFile').onchange,
    confirmHandler: typeof document.querySelector('#confirmImport').onclick,
    summary: document.querySelector('#importSummary').textContent }));
  assert.equal(injected.files, 1); assert.equal(injected.trusted, false);
  assert.equal(injected.reads, baseline ? 1 : 0); assert.equal(injected.open, baseline);
  assert.equal(injected.changeHandler, baseline ? 'function' : 'object');
  assert.equal(injected.confirmHandler, baseline ? 'function' : 'object');
  if (baseline) assert.ok(injected.summary); else assert.equal(injected.summary, '');
  console.log(`PASS ${baseline ? 'previous' : source ? 'source' : 'published'} synthetic export and import: ${JSON.stringify({ exportCount: attempt.links.length, pickerAttempt, injected })}`);

  if (!baseline) {
    const actual = await open();
    for (const [id, suffix] of [['exportJson', '.json'], ['exportSgf', '.sgf']]) {
      await actual.locator('#recordMenu > summary').click();
      const [download] = await Promise.all([actual.waitForEvent('download'), actual.locator(`#${id}`).click()]);
      assert.ok(download.suggestedFilename().endsWith(suffix));
      const text = await readFile(await download.path(), 'utf8');
      if (id === 'exportJson') assert.equal(JSON.parse(text).format, 'gomoku-opening');
      else assert.match(text, /\(;FF\[/);
    }
    await actual.locator('#recordMenu > summary').click();
    await actual.locator('#exportJson').focus();
    const [keyboardDownload] = await Promise.all([actual.waitForEvent('download'), actual.keyboard.press('Enter')]);
    assert.ok(keyboardDownload.suggestedFilename().endsWith('.json'));
    await actual.evaluate(() => document.querySelector('#recordFile').addEventListener('change', event => { window.__realFileChangeTrusted = event.isTrusted; }, { once: true }));
    await actual.locator('#recordMenu > summary').click();
    const [chooser] = await Promise.all([actual.waitForEvent('filechooser'), actual.locator('#importRecord').click()]);
    await chooser.setFiles(recordPath);
    assert.equal(await actual.evaluate(() => window.__realFileChangeTrusted), true);
    await actual.locator('#recordDialog').waitFor({ state: 'visible' });
    await actual.locator('#confirmImport').dispatchEvent('click');
    assert.equal(await actual.locator('#recordDialog').isVisible(), true);
    await actual.locator('#confirmImport').click();
    await actual.locator('#recordDialog').waitFor({ state: 'hidden' });
    await actual.waitForSelector('#boardSvg [data-stone="112"]');
    await actual.waitForSelector('#boardSvg [data-stone="113"]');
    await actual.locator('[data-share-position]').dispatchEvent('click');
    assert.equal(await actual.locator('.position-link-dialog').isVisible(), false);
    await actual.locator('#recordMenu > summary').click();
    await actual.locator('[data-share-position]').click();
    await actual.locator('.position-link-dialog').waitFor({ state: 'visible' });
    assert.match(await actual.locator('.position-link-dialog input').inputValue(), /#position=/);
    await actual.locator('.position-link-dialog [data-dismiss]').click();

    const phone = await open({ simple: true, touch: true });
    await phone.locator('[data-quick-trigger]').tap();
    await phone.locator('[data-quick-tab="tools"]').tap();
    const [quickChooser] = await Promise.all([phone.waitForEvent('filechooser'), phone.locator('[data-quick-import]').tap()]);
    await quickChooser.setFiles(recordPath);
    await phone.locator('#recordDialog').waitFor({ state: 'visible' });
    await phone.locator('#confirmImport').tap();
    await phone.locator('#recordDialog').waitFor({ state: 'hidden' });
    await phone.waitForSelector('#boardSvg [data-stone="112"]');
    await phone.locator('[data-quick-trigger]').tap();
    await phone.locator('[data-archive]').tap();
    await phone.locator('.archive-card').first().waitFor();
    const archiveProbe = await phone.evaluate(() => {
      const original = URL.createObjectURL; let blobs = 0;
      URL.createObjectURL = () => { blobs++; return 'blob:record-qa'; };
      try {
        document.querySelector('[data-backup-export]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        const button = [...document.querySelectorAll('.archive-card button')].find(node => node.textContent === '导出棋谱');
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return blobs;
      } finally { URL.createObjectURL = original; }
    });
    assert.equal(archiveProbe, 0);
    const [backup] = await Promise.all([phone.waitForEvent('download'), phone.locator('[data-backup-export]').tap()]);
    const backupText = await readFile(await backup.path(), 'utf8');
    assert.ok(JSON.parse(backupText).entries.length);
    const [backupChooser] = await Promise.all([phone.waitForEvent('filechooser'), phone.locator('.archive-backup label.image-picker').tap()]);
    const backupPath = join(fixtureDirectory, 'backup.json');
    await writeFile(backupPath, backupText);
    await backupChooser.setFiles(backupPath);
    await phone.locator('[data-backup-confirm]').waitFor({ state: 'visible' });
    await phone.locator('[data-backup-confirm]').dispatchEvent('click');
    assert.equal(await phone.locator('[data-backup-confirm]').isVisible(), true);
    await phone.locator('[data-backup-confirm]').tap();
    await phone.getByText(/已合并/).waitFor();
    await phone.locator('.archive-card').first().getByRole('button', { name: '复盘', exact: true }).tap();
    await phone.locator('[data-save-position]').waitFor();
    const reviewProbe = await phone.evaluate(() => {
      const original = URL.createObjectURL; let blobs = 0;
      URL.createObjectURL = () => { blobs++; return 'blob:record-qa'; };
      try { document.querySelector('[data-save-position]').dispatchEvent(new MouseEvent('click', { bubbles: true })); return blobs; }
      finally { URL.createObjectURL = original; }
    });
    assert.equal(reviewProbe, 0);
    const [reviewDownload] = await Promise.all([phone.waitForEvent('download'), phone.locator('[data-save-position]').tap()]);
    assert.equal(JSON.parse(await readFile(await reviewDownload.path(), 'utf8')).format, 'gomoku-opening');
    console.log(`PASS ${source ? 'source' : 'published'}: real downloads, keyboard, file chooser, confirmation and emulated touch import`);
    console.log(`PASS ${source ? 'source' : 'published'}: archive backup, import confirmation and review export`);
  }
} finally {
  await Promise.all(contexts.map(context => context.close()));
  await browser.close(); await new Promise(resolve => server.close(resolve));
  await rm(fixtureDirectory, { recursive: true, force: true });
}
