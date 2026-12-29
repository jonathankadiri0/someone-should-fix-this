import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium, devices } from 'playwright';

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.QA_CHROMIUM_PATH }); });
after(() => browser?.close());

const root = new URL('../', import.meta.url);
const types = { html: 'text/html', css: 'text/css', js: 'text/javascript', json: 'application/json', woff2: 'font/woff2' };

async function open(options = devices['Pixel 7'], path = '') {
  const context = await browser.newContext({ ...options, serviceWorkers: 'block' });
  const page = await context.newPage();
  const problems = JSON.parse(await readFile(new URL('qa/api-problems.json', root)));
  await page.route('https://ssft.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/problems') return route.fulfill({ json: problems });
    if (pathname.startsWith('/api/')) return route.fulfill({ status: 204 });
    const file = pathname === '/' ? 'index.html' : pathname.slice(1);
    try {
      return await route.fulfill({ contentType: types[file.split('.').pop()] || 'application/octet-stream', body: await readFile(new URL(file, root)) });
    } catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto(`https://ssft.test/${path}`);
  await page.waitForFunction(() => document.querySelector('#problem-card').getAttribute('aria-busy') === 'false');
  return { context, page, guide: page.locator('#swipe-guide'), text: () => page.locator('#problem').innerText() };
}

async function swipe(page, from, to, y = 400) {
  const client = await page.context().newCDPSession(page);
  const send = (type, x) => client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await send('touchStart', from);
  for (let step = 1; step <= 6; step++) await send('touchMove', from + (to - from) * step / 6);
  await send('touchEnd');
}

test('the first visit shows the guide, one swipe moves on, and it never comes back', async () => {
  const { context, page, guide, text } = await open();
  await guide.waitFor();
  const first = await text();
  await swipe(page, 320, 80);
  await page.waitForFunction((before) => document.querySelector('#problem').innerText !== before, first);
  await guide.waitFor({ state: 'hidden' });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#problem-card').getAttribute('aria-busy') === 'false');
  assert.equal(await guide.isVisible(), false);
  await context.close();
});

test('a swipe that starts away from the card still works', async () => {
  const { context, page, text } = await open();
  const first = await text();
  await swipe(page, 320, 80, 780);
  await page.waitForFunction((before) => document.querySelector('#problem').innerText !== before, first);
  await context.close();
});

test('a tap closes the guide without pressing what is underneath', async () => {
  const { context, page, guide, text } = await open();
  const first = await text();
  const pay = await page.locator('#would-pay').boundingBox();
  await page.touchscreen.tap(pay.x + pay.width / 2, pay.y + pay.height / 2);
  await guide.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#would-pay').getAttribute('aria-pressed'), 'false');
  assert.equal(await text(), first);
  await context.close();
});

test('a swipe to the right on the first card brings the guide back', async () => {
  const { context, page, guide, text } = await open();
  const first = await text();
  await swipe(page, 80, 320);
  await page.waitForTimeout(400);
  assert.equal(await guide.isVisible(), true);
  assert.equal(await text(), first);
  await context.close();
});

test('on a laptop the space bar closes the guide and moves on', async () => {
  const { context, page, guide, text } = await open({ viewport: { width: 1280, height: 800 } });
  await guide.waitFor();
  const first = await text();
  await page.keyboard.press('Space');
  await guide.waitFor({ state: 'hidden' });
  assert.notEqual(await text(), first);
  await context.close();
});

test('it stays off the other tabs', async () => {
  const top = await open(undefined, '#top-problems');
  assert.equal(await top.guide.isVisible(), false);
  await top.context.close();
});
