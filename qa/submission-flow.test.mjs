import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';

async function openForm(run, handlers) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem('ssft:swipe-guide', '1'));
    const assets = new Map(await Promise.all(['index.html', 'app.js', 'activity-progress.js', 'discovery.js', 'engagement.js', 'comments.js', 'theme.js', 'style.css', 'app.css']
      .map(async (name) => [name, await readFile(new URL(`../${name}`, import.meta.url))])));
    await page.route('https://ssft.test/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (handlers[path]) return handlers[path](route);
      const file = path === '/' ? 'index.html' : path.slice(1);
      const body = assets.get(file);
      if (!body) return route.fulfill({ status: 404 });
      const contentType = path === '/' ? 'text/html' : file.endsWith('.css') ? 'text/css' : 'text/javascript';
      return route.fulfill({ body, contentType });
    });
    await page.goto('https://ssft.test/');
    await page.locator('#sign-out').waitFor();
    await page.locator('#add-problem').click();
    await run(page);
  } finally {
    await browser.close();
  }
}

const problem = { id: '0123456789abcdef', text: 'Small shops lose sales when stock counts are wrong.', source: 'community' };
const accountA = { id: 'aaaaaaaaaaaaaaaa', provider: 'google', profileComplete: true, canShowFirstName: true };
const accountB = { ...accountA, id: 'bbbbbbbbbbbbbbbb' };
const quota = { error: 'daily_limit_reached', retryAfter: 86400 };

test('editing a quota-blocked draft lets it find a published duplicate', async () => {
  const checked = [];
  const capMessage = 'Today’s limit for new problems has been reached. Please try again tomorrow.';
  await openForm(async (page) => {
    const text = page.locator('#submission-text');
    const submit = page.locator('#submission-submit');
    await text.fill('Delivery drivers lose time when customers give the wrong entrance.');
    await submit.click();
    await page.getByText(capMessage).waitFor();
    assert.equal(await submit.isHidden(), true);
    await text.fill(problem.text);
    assert.equal(await submit.isVisible(), true, 'An edited draft must be submittable for duplicate lookup');
    await submit.click();
    await page.getByRole('button', { name: 'See it' }).waitFor();
    assert.equal(checked.length, 2);
    await text.fill('Small gyms lose customers when opening hours are out of date.');
    await submit.click();
    await page.getByText(capMessage).waitFor();
    assert.equal(await submit.isHidden(), true);
  }, {
    '/api/auth/me': (route) => route.fulfill({ json: { user: accountA } }),
    '/api/profile': (route) => route.fulfill({ json: { preferences: { showFirstName: false } } }),
    '/api/submissions': (route) => {
      const { text } = route.request().postDataJSON();
      checked.push(text);
      return text === problem.text
        ? route.fulfill({ json: { status: 'rejected', reason: 'duplicate', problem } })
        : route.fulfill({ status: 503, json: quota });
    }
  });
});

test('a stale tab refreshes to the current account without carrying over attribution consent', async () => {
  let activeAccount = accountA;
  const submissions = [];
  await openForm(async (page) => {
    const text = page.locator('#submission-text');
    const optIn = page.locator('#show-first-name');
    const submit = page.locator('#submission-submit');
    await page.waitForFunction(() => !document.querySelector('#anonymous-spotter').disabled);
    await text.fill(problem.text);
    await optIn.check();
    activeAccount = accountB;
    await submit.click();
    await page.getByText(/Your account changed/).waitFor({ timeout: 5000 });
    await page.waitForFunction(() => !document.querySelector('#anonymous-spotter').disabled);
    assert.equal(await optIn.isChecked(), false);
    assert.equal(submissions.length, 1, 'The stale draft must not be retried automatically');
    assert.deepEqual(submissions[0], { text: problem.text, accountId: accountA.id, showFirstName: true });
    await text.fill(problem.text);
    await submit.click();
    await page.getByRole('button', { name: 'See it' }).waitFor();
    assert.deepEqual(submissions[1], { text: problem.text, accountId: accountB.id, showFirstName: false });
  }, {
    '/api/auth/me': (route) => route.fulfill({ json: { user: activeAccount } }),
    '/api/profile': (route) => route.fulfill({ json: { preferences: { showFirstName: activeAccount === accountB } } }),
    '/api/submissions': (route) => {
      const body = route.request().postDataJSON();
      submissions.push(body);
      return body.accountId === activeAccount.id
        ? route.fulfill({ json: { status: 'rejected', reason: 'duplicate', problem } })
        : route.fulfill({ status: 409, json: { error: 'account_changed' } });
    }
  });
});

test('a rejected problem offers a wording that fills the box without posting', async () => {
  const checked = [];
  const suggestion = 'Patients lose a day’s pay because overbooked clinics keep them waiting for hours.';
  await openForm(async (page) => {
    const text = page.locator('#submission-text');
    const box = page.locator('#submission-suggestion');
    assert.equal(await box.isHidden(), true);
    await text.fill('The alarmingly long wait times in hospitals and clinics');
    await page.locator('#submission-submit').click();
    await box.waitFor();
    await page.getByText(suggestion).waitFor();
    if (process.env.SHOT_DIR) for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await box.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.SHOT_DIR}/${theme}.png` });
    }
    await page.getByRole('button', { name: 'Use this' }).click();
    assert.equal(await text.inputValue(), suggestion);
    assert.equal(await box.isHidden(), true);
    assert.equal(checked.length, 1, 'Using a suggestion must not post it');
    await page.locator('#submission-submit').click();
    await page.getByRole('button', { name: 'See it' }).waitFor();
    assert.equal(await box.isHidden(), true);
    assert.equal(checked[1], suggestion);
  }, {
    '/api/auth/me': (route) => route.fulfill({ json: { user: accountA } }),
    '/api/profile': (route) => route.fulfill({ json: { preferences: { showFirstName: false } } }),
    '/api/submissions': (route) => {
      const { text } = route.request().postDataJSON();
      checked.push(text);
      return route.fulfill({ json: text === suggestion
        ? { status: 'approved', reason: null, problem: { ...problem, text } }
        : { status: 'rejected', reason: 'unclear', problem: null, suggestion } });
    }
  });
});
