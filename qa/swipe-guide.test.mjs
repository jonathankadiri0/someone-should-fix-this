import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium, devices } from 'playwright';

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.QA_CHROMIUM_PATH }); });
after(() => browser?.close());

const root = new URL('../', import.meta.url);
const types = { html: 'text/html', css: 'text/css', js: 'text/javascript', json: 'application/json', woff2: 'font/woff2' };

async function open(options = devices['Pixel 7'], path = '', { user = null, saved = {} } = {}) {
  const context = await browser.newContext({ ...options, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.addInitScript((items) => { for (const [key, value] of Object.entries(items)) if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, saved);
  const problems = JSON.parse(await readFile(new URL('qa/api-problems.json', root)));
  await page.route('https://ssft.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/problems') return route.fulfill({ json: problems });
    if (pathname === '/api/auth/me') return route.fulfill({ json: { user, providers: { google: true, github: false, email: true } } });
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

const seenGuide = { 'ssft:swipe-guide': '1' };
async function next(page, times) {
  for (let step = 0; step < times; step++) { await page.locator('#next-button').click(); await page.waitForTimeout(60); }
}

test('new visitors get a goal of 8, and one more prompt when they stop after 3', async () => {
  const { context, page, guide } = await open(undefined, '', { saved: seenGuide });
  const goal = page.locator('#first-goal');
  assert.equal(await goal.isVisible(), false);
  await next(page, 3);
  assert.equal(await page.locator('#first-goal-text').innerText(), '3 of 8');
  assert.equal(await guide.isVisible(), false);
  await page.getByText('3 down, 5 to go').waitFor({ timeout: 4000 });
  await swipe(page, 320, 80);
  await guide.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#first-goal-text').innerText(), '4 of 8');
  await next(page, 4);
  await page.locator('#signup-card-title', { hasText: 'That’s 8!' }).waitFor();
  assert.equal(await page.locator('#first-goal-text').innerText(), '8 of 8');
  await next(page, 1);
  assert.equal(await goal.isVisible(), false);
  await next(page, 3);
  await page.waitForTimeout(3000);
  assert.equal(await guide.isVisible(), false);
  await context.close();
});

test('someone who keeps swiping never gets the second prompt', async () => {
  const { context, page, guide } = await open(undefined, '', { saved: seenGuide });
  await next(page, 5);
  await page.waitForTimeout(3000);
  assert.equal(await guide.isVisible(), false);
  await context.close();
});

test('signed-in people see no goal and no second prompt', async () => {
  const { context, page, guide } = await open(undefined, '', { saved: seenGuide,
    user: { id: 'u1', name: 'Ada', provider: 'google', profileComplete: true } });
  await page.waitForTimeout(300);
  if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
  await next(page, 3);
  await page.waitForTimeout(3000);
  assert.equal(await page.locator('#first-goal').isVisible(), false);
  assert.equal(await guide.isVisible(), false);
  await context.close();
});
