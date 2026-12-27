import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';

const NAMES = ['index.html', 'app.js', 'app-shell.js', 'activity-progress.js', 'engagement.js', 'discovery.js',
  'comments.js', 'theme.js', 'style.css', 'app.css', 'seed-problems.json'];

async function open(browser, state) {
  const assets = new Map(await Promise.all(NAMES.map(async (name) => [name, await readFile(new URL(`../${name}`, import.meta.url))])));
  const problems = JSON.parse(assets.get('seed-problems.json')).slice(0, 12);
  const calls = [];
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route('https://ssft.test/**', async (route) => {
    const request = route.request();
    const { pathname: path, searchParams } = new URL(request.url());
    const body = request.method() === 'GET' ? null : request.postDataJSON();
    if (path.startsWith('/api/')) calls.push({ path, method: request.method(), body });
    if (path === '/api/auth/me') return route.fulfill({ json: { user: state.user, comments: true, providers: { google: true, github: true, email: state.email !== false } } });
    if (path === '/api/problems') return route.fulfill({ json: searchParams.has('id') ? { problem: problems.find(({ id }) => id === searchParams.get('id')) } : { problems } });
    if (path === '/api/reactions' && body) return route.fulfill({ json: { counted: true, counts: { haveThisToo: 1, like: 7, repost: 0, score: 20 } } });
    if (path === '/api/reactions') return route.fulfill({ json: { counts: Object.fromEntries(searchParams.get('ids').split(',').map((id) => [id, { like: 6 }])) } });
    if (path === '/api/subscribers') return route.fulfill({ json: state.prefs || {} });
    if (path === '/api/follows') return route.fulfill({ json: { following: body && request.method() === 'POST' } });
    if (path === '/api/builds') return route.fulfill({ status: 202, json: { status: 'pending' } });
    if (path.startsWith('/api/')) return route.fulfill({ json: {} });
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (!assets.has(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ body: assets.get(file), contentType: path === '/' ? 'text/html' : file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : 'text/javascript' });
  });
  await page.goto('https://ssft.test/');
  await page.waitForFunction(() => !document.querySelector('#would-pay').disabled);
  return { page, calls, sent: (path) => calls.filter((call) => call.path === path && call.method !== 'GET') };
}

test('fix alerts and builder links', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.QA_CHROMIUM_PATH });
  t.after(() => browser.close());

  await t.test('a new visitor is asked once, straight after "I’d pay", and can carry on', async () => {
    const { page, sent } = await open(browser, { user: null });
    await page.locator('#would-pay').click();
    await page.locator('#follow-card').waitFor();
    await page.locator('#follow-email').fill('reader@example.test');
    await page.locator('#follow-submit').click();
    await page.getByText('Check your inbox and tap the link').waitFor();
    const [{ body }] = sent('/api/auth/email');
    const [{ body: vote }] = sent('/api/reactions');
    assert.equal(body.fixAlerts, true);
    assert.deepEqual(body.followIds, [vote.problemId]);
    assert.equal(body.return, `/?following=${vote.problemId}`);
    await page.locator('#next-button').click();
    await page.locator('#follow-card').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !document.querySelector('#would-pay').disabled);
    await page.locator('#would-pay').click();
    await page.getByRole('button', { name: 'Tell me when it’s fixed' }).waitFor();
    assert.equal(await page.locator('#follow-card').isVisible(), false);
    await page.close();
  });

  await t.test('no email sign-in means no ask', async () => {
    const { page } = await open(browser, { user: null, email: false });
    await page.locator('#would-pay').click();
    await page.getByText('Saved. No payment taken').waitFor();
    assert.equal(await page.locator('#follow-card').isVisible(), false);
    await page.close();
  });

  await t.test('someone who already gets alerts is followed quietly and can undo it', async () => {
    const { page, sent } = await open(browser, { user: { id: 'r', provider: 'email', profileComplete: true },
      prefs: { hasEmail: true, fixAlerts: true, email: 'r@example.test' } });
    await page.waitForTimeout(300);
    await page.locator('#would-pay').click();
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.getByText('Okay, no email for this one.').waitFor();
    assert.deepEqual(sent('/api/follows').map(({ method }) => method), ['POST', 'DELETE']);
    await page.close();
  });

  await t.test('building needs an account, then sends the link for review', async () => {
    const visitor = await open(browser, { user: null });
    await visitor.page.locator('#build-button').click();
    await visitor.page.getByText('Sign in to add what you’re building').waitFor();
    await visitor.page.close();
    const { page, sent } = await open(browser, { user: { id: 'b', provider: 'google', profileComplete: true } });
    await page.waitForTimeout(300);
    await page.locator('#build-button').click();
    await page.locator('#build-url').fill('myfix.com');
    await page.locator('#build-submit').click();
    await page.getByText('Got it. We’ll check your link').waitFor();
    assert.equal(sent('/api/builds')[0].body.link, 'myfix.com');
    await page.locator('#build-dismiss').click();
    assert.equal(await page.locator('#problem').isVisible(), true);
    await page.close();
  });
});
