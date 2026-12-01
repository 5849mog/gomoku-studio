import { pointSelector } from "../tests/board-selectors.js";
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createDevServer } from './dev-server.js';

const source = process.argv.includes('--source');
const server = await createDevServer({ port: 0, source, isolated: false });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const contexts = [await browser.newContext({ serviceWorkers: 'block' }), await browser.newContext({ serviceWorkers: 'block' })];
try {
  await Promise.all(contexts.map(c => c.addInitScript(() => localStorage.setItem('gomoku-assisted-input', 'true'))));
  const pages = await Promise.all(contexts.map(c => c.newPage()));
  const errors = [];
  pages.forEach(page => page.on('pageerror', error => errors.push(error.message)));
  const url = `http://127.0.0.1:${server.address().port}/${source ? '__source__/' : ''}lan.html`;
  await Promise.all(pages.map(page => page.goto(url)));
  for (const page of pages) {
    assert.equal(await page.locator('#lanInputCompatibility, [data-input-compat]').count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('gomoku-assisted-input')), 'true');
  }
  const [host, guest] = pages;
  await host.locator('#host').click();
  await host.waitForFunction(() => document.querySelector('#outgoing').value.length > 20);
  const offer = await host.locator('#outgoing').inputValue();
  await guest.locator('#join').click();
  await guest.locator('#incoming').fill('bad code'); await guest.locator('#submit').click();
  await guest.getByText('连接码无效，请完整复制').waitFor();
  await guest.locator('#incoming').fill(offer); await guest.locator('#submit').click();
  await guest.waitForFunction(() => document.querySelector('#outgoing').value.length > 20);
  const answer = await guest.locator('#outgoing').inputValue();
  await host.locator('#incoming').fill(answer); await host.locator('#submit').click();
  await Promise.all(pages.map(page => page.locator('#connected').waitFor({ timeout: 30000 })));
  await host.locator(`#lanBoard ${pointSelector(0)}`).dispatchEvent('click');
  assert.equal(await host.locator('#lanBoard [data-stone]').count(), 0);
  assert.equal(await guest.locator('#lanBoard [data-stone]').count(), 0);
  for (const [page,index] of [[host,0],[guest,15],[host,1],[guest,16],[host,2],[guest,17],[host,3],[guest,18],[host,4]]) {
    await page.locator(`#lanBoard ${pointSelector(index)}`).click({ force: true });
    await Promise.all(pages.map(p => p.locator(`#lanBoard [data-stone="${index}"]`).waitFor({timeout:10000})));
  }
  for (const page of pages) {
    assert.equal(await page.locator('#status').textContent(), '黑棋获胜');
    assert.equal(await page.locator('#lanBoard [data-stone]').count(), 9);
  }
  await host.locator('#disconnect').click();
  await guest.getByText(/对方已结束联机/).waitFor({timeout:10000});
  assert.deepEqual(errors, []);
  console.log(`PASS ${source ? 'source' : 'published'}: WebRTC offer/answer, legacy preference ignored, two peers, win and disconnect`);
} finally { await Promise.all(contexts.map(c => c.close())); await browser.close(); await new Promise(r => server.close(r)); }
